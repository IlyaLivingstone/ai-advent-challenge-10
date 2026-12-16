package brain.server;

import brain.Agent;
import brain.Knowledge;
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
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.Semaphore;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.transaction.event.TransactionalEventListener;
import org.springframework.web.bind.annotation.RestController;

@RestController
class AgentController implements AgentApi {
    private static final Duration HISTORY_TTL = Duration.ofMinutes(30);
    private static final int MAX_DIALOGS = 256, MAX_MESSAGES = 8, MAX_HISTORY = 16_000;
    private static final int MAX_CONTEXT_SOURCES = 120;
    private static final String ERROR = "Не удалось завершить запрос к агенту. Задачи не изменены.";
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
    private final Set<Dialog> busy = ConcurrentHashMap.newKeySet();
    private final Semaphore concurrentTurns = new Semaphore(32);
    private final Map<Dialog, Context> contexts = new LinkedHashMap<>(16, 0.75f, true);

    AgentController(ObjectProvider<Agent> agent, ObjectProvider<Knowledge> knowledge, TaskStore tasks,
                    AgentSources sources, AgentProposals proposals, ObjectMapper json) {
        this.agent = agent;
        this.knowledge = knowledge;
        this.tasks = tasks;
        this.sources = sources;
        this.proposals = proposals;
        this.json = json;
    }

    @Override public AgentReply agentTurn(AgentRequest request) {
        if (request.threadId() == null || request.question() == null || request.question().isBlank()
                || !NoteValidation.storable(request.question(), 4000)) throw ApiFailure.invalid();
        BrainController.validate(request.filters());
        var zone = zone(request.timeZone());
        var dialog = new Dialog(ApiSecurity.owner(), request.threadId());
        if (!busy.add(dialog)) throw ApiFailure.conflict(null);
        try {
            if (!concurrentTurns.tryAcquire()) throw ApiFailure.unavailable();
            try { return run(dialog, request, zone); }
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
            var text = result.status() == AgentStatus.PROPOSAL ? PROPOSED : result.text();
            String assistant = assistantEntry(result.status(), text, tools.candidates());
            if (tools.proposal() != null) proposals.stage(dialog.owner(), dialog.thread(), tools.proposal(), tools.versions());
            remember(dialog, request.filters(), messages, question, assistant, tools.versions());
            return new AgentReply(dialog.thread(), result.status(), text, tools.steps(), tools.citations(), tools.proposal(), null);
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
