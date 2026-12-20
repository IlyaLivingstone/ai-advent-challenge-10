package brain.server;

import brain.Agent;
import brain.Knowledge;
import brain.ai.LlmTelemetry;
import brain.ai.ChatLengthException;
import brain.ai.EmptyChatReplyException;
import brain.ai.LlmRejection;
import brain.ai.ResponseSizeException;
import brain.api.*;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneId;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CancellationException;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.Semaphore;
import java.util.function.BooleanSupplier;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.transaction.event.TransactionalEventListener;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;

@RestController
class AgentController implements AgentApi, ConversationApi {
    private static final Duration HISTORY_TTL = Duration.ofMinutes(30);
    private static final int MAX_DIALOGS = 256, MAX_MESSAGES = 8, MAX_HISTORY = 16_000;
    private static final int MAX_CONTEXT_SOURCES = 120;
    private static final String ERROR = "Не удалось завершить запрос к агенту. Задачи не изменены.";
    private static final String TOO_LARGE = "Ответ ИИ превысил допустимый размер. Попросите более короткий ответ или уточните запрос.";
    private static final String TRUNCATED = "ИИ достиг лимита длины ответа. Попросите краткий ответ или разделите вопрос на части.";
    private static final String EMPTY_REPLY = "ИИ вернул пустой ответ. Попробуйте уточнить вопрос.";
    private static final String PROPOSED = "Изменение подготовлено. Проверьте его и подтвердите или отмените.";

    private record Dialog(UUID owner, UUID thread) {}
    private record Context(List<Agent.Message> messages, Filters filters, AgentSources.Versions versions, Instant expiresAt) {}
    private record AssistantEntry(AgentStatus status, String text, List<AgentTurnTools.Candidate> candidates) {}

    private final ObjectProvider<Agent> agent;
    private final ObjectProvider<Knowledge> knowledge;
    private final TaskStore tasks;
    private final AgentSources sources;
    private final AgentProposals proposals;
    private final ObjectMapper json;
    private final ConversationStore conversations;
    private final Streams streams;
    private final LlmGuard llm;
    private final Set<Dialog> busy = ConcurrentHashMap.newKeySet();
    private final Semaphore concurrentTurns = new Semaphore(32);
    private final Map<Dialog, Context> contexts = new LinkedHashMap<>(16, 0.75f, true);

    AgentController(ObjectProvider<Agent> agent, ObjectProvider<Knowledge> knowledge, TaskStore tasks,
                    AgentSources sources, AgentProposals proposals, ObjectMapper json,
                    ConversationStore conversations, Streams streams, LlmGuard llm) {
        this.agent = agent;
        this.knowledge = knowledge;
        this.tasks = tasks;
        this.sources = sources;
        this.proposals = proposals;
        this.json = json;
        this.conversations = conversations;
        this.streams = streams;
        this.llm = llm;
    }

    @Override public List<ConversationSummary> conversations() { return conversations.summaries(ApiSecurity.owner()); }

    @Override public List<ConversationTurn> conversationHistory(UUID threadId) {
        return conversations.recent(ApiSecurity.owner(), threadId, 100).reversed().stream()
                .map(ConversationStore.Stored::turn).toList();
    }

    @Override public SseEmitter conversationStream(String trace, ConversationRequest request) {
        if (request.threadId() == null || request.question() == null || request.question().isBlank()
                || !NoteValidation.storable(request.question(), 4000)) throw ApiFailure.invalid();
        BrainController.validate(request.filters());
        var zone = zone(request.timeZone());
        var dialog = new Dialog(ApiSecurity.owner(), request.threadId());
        llm.requested(LlmGuard.Operation.conversation);
        var impl = agent.getIfAvailable();
        if (impl == null) throw ApiFailure.unavailable();
        if (!busy.add(dialog)) throw ApiFailure.conflict(null);
        if (!concurrentTurns.tryAcquire()) {
            busy.remove(dialog);
            throw llm.busy();
        }
        Runnable settled = () -> {
            busy.remove(dialog);
            concurrentTurns.release();
        };
        try {
            llm.admitUser(dialog.owner());
            return streams.conversation((output, cancelled) -> stream(dialog, request, zone, impl, output, cancelled),
                    settled, "1".equals(trace));
        } catch (RuntimeException ex) {
            settled.run();
            throw ex;
        }
    }

    private void stream(Dialog dialog, ConversationRequest request, ZoneId zone, Agent impl,
                        Streams.ConversationOutput output, BooleanSupplier cancelled) {
        boolean readOnly = Boolean.TRUE.equals(request.readOnly());
        if (readOnly) proposals.enterReadOnly(dialog.owner(), dialog.thread(), cancelled);
        var filters = effectiveFilters(request.filters());
        var history = durableContext(dialog, filters);
        var question = request.question().strip();
        var input = String.join("\n", history.messages().stream().filter(m -> m.role().equals("user"))
                .map(Agent.Message::content).toList()) + "\n" + question;
        var tools = new AgentTurnTools(dialog.owner(), filters, input, tasks, sources, knowledge::getIfAvailable,
                json, history.versions(), readOnly, cancelled, output);
        if (tools.cancelled()) throw new CancellationException();
        Agent.Result result;
        try {
            result = impl.run(history.messages(), question, LocalDate.now(zone), tools);
        } catch (EmptyChatReplyException empty) {
            if (!tools.cancelled()) output.standard().accept(new ConversationEvent(ConversationEventType.error, EMPTY_REPLY, null, null, null));
            return;
        } catch (ChatLengthException truncated) {
            if (!tools.cancelled()) output.standard().accept(new ConversationEvent(ConversationEventType.error, TRUNCATED, null, null, null));
            return;
        } catch (ResponseSizeException tooLarge) {
            if (!tools.cancelled()) output.standard().accept(new ConversationEvent(ConversationEventType.error, TOO_LARGE, null, null, null));
            return;
        }
        if (tools.cancelled()) throw new CancellationException();
        if (tools.failed() || !valid(result, tools) || (readOnly && result.status() == AgentStatus.PROPOSAL)) {
            System.getLogger(AgentController.class.getName()).log(System.Logger.Level.WARNING,
                    "conversation_rejected stage=" + (tools.failed() ? "tools" : "agent_result"));
            throw ApiFailure.invalid();
        }
        String text = replyText(result, tools.proposal());
        var reply = new AgentReply(dialog.thread(), result.status(), text, tools.steps(), tools.citations(), tools.proposal(), null);
        var turn = new ConversationStore.NewTurn(UUID.randomUUID(), question, reply,
                conversations.assistant(result.status(), text, tools.candidates(), readOnly), filters, readOnly, tools.versions());
        String stage = "record";
        try {
            proposals.record(dialog.owner(), dialog.thread(), turn, cancelled);
            stage = "source_revision";
            if (!sources.current(dialog.owner(), turn.versions())) throw ApiFailure.conflict(null);
            stage = "send_done";
            output.standard().accept(new ConversationEvent(ConversationEventType.done, null, null, null, reply));
        } catch (RuntimeException deliveryOrCommitFailure) {
            System.getLogger(AgentController.class.getName()).log(System.Logger.Level.WARNING, "conversation_rejected stage=" + stage);
            // If transport failed during terminal publication (or commit outcome was uncertain),
            // retract only this request's row/draft. No task write can run on a stream worker.
            boolean interrupted = Thread.interrupted();
            try { proposals.discard(dialog.owner(), dialog.thread(), turn); }
            finally { if (interrupted) Thread.currentThread().interrupt(); }
            throw deliveryOrCommitFailure;
        }
    }

    private static String replyText(Agent.Result result, AgentProposal proposal) {
        if (proposal == null) return result.text();
        if (proposal.note() != null) return "Проверьте заметку перед сохранением. "
                + (proposal.changes().isEmpty() ? "Задач нет." : "Выберите связанные задачи: " + proposal.changes().size() + ".");
        if (proposal.changes() == null) return PROPOSED;
        return "Задач в группе: " + proposal.changes().size() + ". Проверьте изменения и подтвердите выбранные задачи.";
    }

    private Context durableContext(Dialog dialog, Filters filters) {
        var cutoff = Instant.now().minus(HISTORY_TTL);
        var messages = new ArrayList<Agent.Message>();
        var notes = new LinkedHashMap<UUID, Long>();
        var tasks = new LinkedHashMap<UUID, Long>();
        int size = 0;
        for (var entry : conversations.recent(dialog.owner(), dialog.thread(), MAX_MESSAGES / 2)) {
            var turn = entry.turn();
            if (turn.createdAt().isBefore(cutoff) || !Objects.equals(entry.filters(), filters)
                    || !NoteValidation.storable(turn.question(), 4000) || !sources.current(dialog.owner(), entry.versions())) break;
            size += turn.question().length() + entry.assistant().length();
            if (size > MAX_HISTORY || notes.size() + tasks.size() + entry.versions().notes().keySet().stream()
                    .filter(id -> !notes.containsKey(id)).count() + entry.versions().tasks().keySet().stream()
                    .filter(id -> !tasks.containsKey(id)).count() > MAX_CONTEXT_SOURCES) break;
            notes.putAll(entry.versions().notes());
            tasks.putAll(entry.versions().tasks());
            messages.addFirst(new Agent.Message("assistant", entry.assistant()));
            messages.addFirst(new Agent.Message("user", turn.question()));
        }
        var versions = new AgentSources.Versions(Map.copyOf(notes), Map.copyOf(tasks));
        if (!sources.current(dialog.owner(), versions)) return new Context(List.of(), filters, AgentSources.Versions.empty(), cutoff);
        return new Context(List.copyOf(messages), filters, versions, cutoff);
    }

    private static Filters effectiveFilters(Filters filters) {
        if (filters == null) return null;
        var tags = filters.tags() == null || filters.tags().isEmpty() ? null : filters.tags().stream().distinct().sorted().toList();
        Boolean archived = Boolean.TRUE.equals(filters.archived()) ? true : null;
        if (tags == null && archived == null && filters.category() == null && filters.favorite() == null
                && filters.from() == null && filters.to() == null) return null;
        return new Filters(tags, filters.category(), filters.favorite(), archived, filters.from(), filters.to());
    }

    @Override public AgentReply agentTurn(AgentRequest request) {
        if (request.threadId() == null || request.question() == null || request.question().isBlank()
                || !NoteValidation.storable(request.question(), 4000)) throw ApiFailure.invalid();
        BrainController.validate(request.filters());
        var zone = zone(request.timeZone());
        var dialog = new Dialog(ApiSecurity.owner(), request.threadId());
        llm.requested(LlmGuard.Operation.agent_turn);
        if (!busy.add(dialog)) throw ApiFailure.conflict(null);
        try {
            if (!concurrentTurns.tryAcquire()) throw llm.busy();
            try {
                llm.admitUser(dialog.owner());
                return LlmTelemetry.inNewTurn(() -> run(dialog, request, zone));
            }
            finally { concurrentTurns.release(); }
        } finally { busy.remove(dialog); }
    }

    @Override public AgentReply agentDecision(AgentDecisionRequest request) {
        if (request.threadId() == null || request.proposalId() == null || request.decision() == null) throw ApiFailure.invalid();
        var dialog = new Dialog(ApiSecurity.owner(), request.threadId());
        if (!busy.add(dialog)) throw ApiFailure.conflict(null);
        try { return proposals.decide(dialog.owner(), request); }
        finally { busy.remove(dialog); }
    }

    private AgentReply run(Dialog dialog, AgentRequest request, ZoneId zone) {
        var history = context(dialog, request.filters());
        var messages = history == null ? List.<Agent.Message>of() : history.messages();
        var versions = history == null ? AgentSources.Versions.empty() : history.versions();
        String question = request.question().strip();
        String input = String.join("\n", messages.stream().filter(message -> message.role().equals("user"))
                .map(Agent.Message::content).toList()) + "\n" + question;
        var tools = new AgentTurnTools(dialog.owner(), request.filters(), input, tasks, sources, knowledge::getIfAvailable, json, versions);
        var impl = agent.getIfAvailable();
        if (impl == null) return error(dialog, tools.steps());
        try {
            var result = impl.run(messages, question, LocalDate.now(zone), tools);
            if (tools.failed() || !valid(result, tools) || !sources.current(dialog.owner(), tools.versions())) {
                return error(dialog, tools.steps());
            }
            var text = replyText(result, tools.proposal());
            String assistant = assistantEntry(result.status(), text, tools.candidates());
            if (tools.proposal() != null) proposals.stage(dialog.owner(), dialog.thread(), tools.proposal(), tools.versions());
            remember(dialog, request.filters(), messages, question, assistant, tools.versions());
            return new AgentReply(dialog.thread(), result.status(), text, tools.steps(), tools.citations(), tools.proposal(), null);
        } catch (EmptyChatReplyException empty) {
            return new AgentReply(dialog.thread(), AgentStatus.ERROR, EMPTY_REPLY, tools.steps(), List.of(), null, null);
        } catch (ChatLengthException truncated) {
            return new AgentReply(dialog.thread(), AgentStatus.ERROR, TRUNCATED, tools.steps(), List.of(), null, null);
        } catch (ResponseSizeException tooLarge) {
            return new AgentReply(dialog.thread(), AgentStatus.ERROR, TOO_LARGE, tools.steps(), List.of(), null, null);
        } catch (LlmRejection rejected) {
            throw rejected;
        } catch (RuntimeException failed) {
            // Never disclose provider payloads, database errors, or a staged mutation without a proposal response.
            return error(dialog, tools.steps());
        }
    }

    private static boolean valid(Agent.Result result, AgentTurnTools tools) {
        if (result == null || result.status() == null || result.text() == null || result.text().isBlank()
                || !NoteValidation.storable(result.text(), 4000)) return false;
        return switch (result.status()) {
            case PROPOSAL -> tools.proposal() != null;
            case ANSWER, CLARIFY -> tools.proposal() == null;
            default -> false;
        };
    }

    private Context context(Dialog dialog, Filters filters) {
        Context previous;
        synchronized (contexts) { previous = contexts.get(dialog); }
        if (previous == null) return null;
        if (previous.expiresAt().isAfter(Instant.now()) && Objects.equals(previous.filters(), filters)
                && sources.current(dialog.owner(), previous.versions())) return previous;
        synchronized (contexts) { contexts.remove(dialog); }
        return null;
    }

    private void remember(Dialog dialog, Filters filters, List<Agent.Message> history, String question, String assistant,
                          AgentSources.Versions versions) {
        var messages = new ArrayList<>(history);
        messages.add(new Agent.Message("user", question));
        messages.add(new Agent.Message("assistant", assistant));
        while (messages.size() > MAX_MESSAGES || messages.stream().mapToInt(m -> m.content().length()).sum() > MAX_HISTORY) {
            messages.subList(0, 2).clear();
        }
        synchronized (contexts) {
            // Transitive dependencies may outlast trimmed messages. Bound them by resetting the context.
            if (versions.notes().size() + versions.tasks().size() > MAX_CONTEXT_SOURCES) {
                contexts.remove(dialog);
                return;
            }
            contexts.put(dialog, new Context(List.copyOf(messages), filters, versions, Instant.now().plus(HISTORY_TTL)));
            while (contexts.size() > MAX_DIALOGS) contexts.remove(contexts.keySet().iterator().next());
        }
    }

    @Scheduled(fixedDelay = 60000)
    void expireHistory() {
        var now = Instant.now();
        synchronized (contexts) { contexts.values().removeIf(value -> !value.expiresAt().isAfter(now)); }
    }

    @TransactionalEventListener
    void forgetHistory(AgentSources.Changed changed) {
        synchronized (contexts) {
            contexts.entrySet().removeIf(entry -> {
                if (!entry.getKey().owner().equals(changed.owner())) return false;
                var revisions = entry.getValue().versions();
                return (changed.task() ? revisions.tasks() : revisions.notes()).containsKey(changed.id());
            });
        }
    }

    private String assistantEntry(AgentStatus status, String text, List<AgentTurnTools.Candidate> candidates) {
        var context = new ArrayList<>(candidates);
        String excerpt = AgentTurnTools.clip(text, 1600);
        try {
            for (;;) {
                String encoded = json.writeValueAsString(new AssistantEntry(status, excerpt, context));
                if (encoded.length() <= 4000) return encoded;
                if (excerpt.length() > 400) excerpt = AgentTurnTools.clip(excerpt, excerpt.length() / 2);
                else context.removeLast();
            }
        } catch (JsonProcessingException e) { throw new IllegalStateException("Cannot encode agent history", e); }
    }

    private static ZoneId zone(String zone) {
        if (zone == null) return ZoneOffset.UTC;
        if (!NoteValidation.storable(zone, 100) || !ZoneId.getAvailableZoneIds().contains(zone)) throw ApiFailure.invalid();
        return ZoneId.of(zone);
    }

    private static AgentReply error(Dialog dialog, List<AgentStep> steps) {
        return new AgentReply(dialog.thread(), AgentStatus.ERROR, ERROR, steps, List.of(), null, null);
    }
}
