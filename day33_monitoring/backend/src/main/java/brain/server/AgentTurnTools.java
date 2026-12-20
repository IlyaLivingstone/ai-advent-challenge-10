package brain.server;

import brain.Agent;
import brain.Knowledge;
import brain.ai.LlmTelemetry;
import brain.api.*;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.core.JsonParser;
import com.fasterxml.jackson.databind.DeserializationFeature;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.time.Instant;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CancellationException;
import java.util.function.BooleanSupplier;
import java.util.function.Consumer;
import java.util.function.Supplier;

/** One synchronous callback bound to a single authenticated turn. Callbacks never write. */
final class AgentTurnTools implements Agent.Tools {
    record Candidate(UUID id, String kind, String title) {}
    private static final Set<String> WRITES = Set.of("create_task", "update_task", "batch_tasks", "create_note");
    private static final Set<String> TASK_FILTERS = Set.of("query", "noteId", "done", "dueDate", "priority");
    private static final int MAX_CALLS = 6, MAX_RESULT = 19_000;
    private static final String FAILED_TOOL = "Не удалось выполнить инструмент. Проверьте параметры или уточните запрос.";

    private final UUID owner;
    private final Filters filters;
    private final String userInput;
    private final TaskStore tasks;
    private final AgentSources sources;
    private final Supplier<Knowledge> knowledge;
    private final ObjectMapper json;
    private final Map<UUID, Long> noteVersions, taskVersions;
    private final Map<UUID, Citation> citations = new LinkedHashMap<>();
    private final Map<UUID, Candidate> candidates = new LinkedHashMap<>();
    private final List<AgentStep> steps = new ArrayList<>();
    private final boolean readOnly;
    private final BooleanSupplier disconnected;
    private final Consumer<ConversationEvent> emit;
    private final Consumer<SynapseSourceEvent> emitLinkedSource;
    private final RagTrace trace;
    private final Map<UUID, ChunkRef> citationChunks = new LinkedHashMap<>();
    private final List<SynapseSourceEvent> pendingLinkedSources = new ArrayList<>();
    private List<ChunkRef> retrieved = List.of(), selectedContext = List.of();
    private AgentProposal proposal;
    private boolean failed;
    private int streamed;

    AgentTurnTools(UUID owner, Filters filters, String userInput, TaskStore tasks, AgentSources sources,
                   Supplier<Knowledge> knowledge, ObjectMapper json, AgentSources.Versions previous) {
        this(owner, filters, userInput, tasks, sources, knowledge, json, previous, false, () -> false, null);
    }

    AgentTurnTools(UUID owner, Filters filters, String userInput, TaskStore tasks, AgentSources sources,
                   Supplier<Knowledge> knowledge, ObjectMapper json, AgentSources.Versions previous,
                   boolean readOnly, BooleanSupplier disconnected, Streams.ConversationOutput output) {
        this.owner = owner;
        this.filters = filters;
        this.userInput = userInput.toLowerCase(Locale.ROOT);
        this.tasks = tasks;
        this.sources = sources;
        this.knowledge = knowledge;
        this.json = json;
        this.readOnly = readOnly;
        this.disconnected = disconnected;
        emit = output == null ? null : output.standard();
        emitLinkedSource = output == null ? null : output.source();
        trace = output == null || output.rag() == null ? null : new RagTrace(output.rag(), this::traceCurrent, this::checkCancelled);
        noteVersions = new LinkedHashMap<>(previous.notes());
        taskVersions = new LinkedHashMap<>(previous.tasks());
    }

    @Override public boolean readOnly() { return readOnly; }
    @Override public boolean cancelled() { return disconnected.getAsBoolean() || Thread.currentThread().isInterrupted(); }

    @Override public void delta(String text) {
        checkCancelled();
        if (emit == null || failed || proposal != null || text == null || text.isEmpty()) return;
        if (!NoteValidation.storable(text, 4000 - streamed) || !sources.current(owner, versions())) {
            failed = true;
            throw ApiFailure.invalid();
        }
        streamed += text.length();
        emit.accept(new ConversationEvent(ConversationEventType.delta, text, null, null, null));
    }

    private void checkCancelled() { if (cancelled()) throw new CancellationException(); }

    @Override public void contextDispatched() {
        if (trace == null) return;
        var published = trace.contextDispatched();
        // In the opted-in stream, signal an exact source only after the generator accepted
        // the search tool result. The ordinary stream still publishes its source at tool time.
        for (var source : pendingLinkedSources) {
            checkCancelled();
            if (!traceCurrent(List.of(source.chunk()))) continue;
            checkCancelled();
            if (published.contains(source.chunk())) emitLinkedSource.accept(source);
            else emit.accept(new ConversationEvent(ConversationEventType.source, null, null, source.citation(), null));
        }
        pendingLinkedSources.clear();
    }

    private boolean traceCurrent(List<ChunkRef> chunks) {
        var revisions = new LinkedHashMap<UUID, Long>();
        for (var chunk : chunks) {
            var old = revisions.putIfAbsent(chunk.noteId(), chunk.version());
            if (old != null && !old.equals(chunk.version())) return false;
        }
        try { return sources.current(owner, new AgentSources.Versions(revisions, Map.of())); }
        catch (org.springframework.dao.DataAccessException unavailable) { return false; }
    }

    @Override public String call(String name, String raw) {
        checkCancelled();
        retrieved = List.of();
        selectedContext = List.of();
        var oldCitations = emit == null ? Set.<UUID>of() : Set.copyOf(citations.keySet());
        try {
            if (failed || steps.size() >= MAX_CALLS || proposal != null || name == null || !knownTool(name)
                    || (readOnly && WRITES.contains(name))
                    || raw == null || raw.length() > 16_000 || !sources.current(owner, versions())) throw ApiFailure.invalid();
            JsonNode args = json.readerFor(JsonNode.class).with(DeserializationFeature.FAIL_ON_TRAILING_TOKENS)
                    .with(JsonParser.Feature.STRICT_DUPLICATE_DETECTION).readValue(raw);
            if (args == null || !args.isObject()) throw ApiFailure.invalid();
            var result = LlmTelemetry.executeTool(LlmTelemetry.Tool.valueOf(name), () -> switch (name) {
                case "search_notes" -> search(args);
                case "list_tasks", "count_tasks" -> tasks(name, args);
                case "create_task", "update_task", "batch_tasks" -> draft(name, args);
                case "create_note" -> draftNote(args);
                default -> throw ApiFailure.invalid();
            });
            if (!sources.current(owner, versions())) {
                steps.removeLast();
                throw ApiFailure.invalid();
            }
            checkCancelled();
            if (emit != null) {
                emit.accept(new ConversationEvent(ConversationEventType.step, null, steps.getLast(), null, null));
                if (trace != null) trace.retrieve(retrieved);
                for (var entry : citations.entrySet()) if (!oldCitations.contains(entry.getKey())) {
                    checkCancelled();
                    if (!sources.current(owner, versions())) throw ApiFailure.conflict(null);
                    var chunk = citationChunks.get(entry.getKey());
                    if (emitLinkedSource != null && chunk != null) {
                        pendingLinkedSources.add(new SynapseSourceEvent(SynapseSourceType.source, entry.getValue(), chunk));
                    } else emit.accept(new ConversationEvent(ConversationEventType.source, null, null, entry.getValue(), null));
                }
            }
            if (trace != null) trace.selected(selectedContext);
            return result;
        } catch (CancellationException closed) {
            throw closed;
        } catch (RuntimeException | JsonProcessingException invalid) {
            failed = true;
            if (steps.size() < MAX_CALLS) {
                var safeName = name != null && knownTool(name) ? name : "unknown";
                var step = new AgentStep(safeName, FAILED_TOOL, false);
                steps.add(step);
                if (emit != null) emit.accept(new ConversationEvent(ConversationEventType.step, null, step, null, null));
            }
            return encode(Map.of("ok", false, "error", FAILED_TOOL));
        }
    }

    private String search(JsonNode args) {
        fields(args, Set.of("query"));
        var query = required(text(args, "query", 1000, false));
        var rag = knowledge.get();
        if (rag == null) throw ApiFailure.unavailable();
        var found = new ArrayList<Map<String, Object>>();
        var request = new Search(query, filters, 6);
        var result = trace == null ? rag.search(owner, request).stream().limit(6).map(hit -> new Knowledge.SearchEvidence(hit, null)).toList()
                : rag.searchEvidence(owner, request);
        var hits = new ArrayList<ChunkRef>();
        var selected = new ArrayList<ChunkRef>();
        boolean full = false;
        for (var evidence : result.stream().limit(6).toList()) {
            var hit = evidence.hit();
            if (hit == null || hit.id() == null) continue;
            boolean duplicate = found.stream().anyMatch(item -> hit.id().equals(item.get("id")));
            if ((trace == null && duplicate) || hit.excerpt() == null || hit.excerpt().isBlank()
                    || !NoteValidation.storable(hit.excerpt(), 2000)) continue;
            var note = sources.publicNote(owner, hit.id());
            if (note == null || !AgentSources.matches(note, filters) || !note.text().contains(hit.excerpt())) continue;
            var ref = evidence.chunk();
            if (ref != null && (!note.id().equals(ref.noteId()) || !note.version().equals(ref.version())
                    || ref.ordinal() == null || ref.ordinal() < 0)) ref = null;
            if (ref != null) hits.add(ref);
            if (full || duplicate) continue;
            var quote = clip(hit.excerpt(), 800);
            var title = note.title() == null || note.title().isBlank() ? clip(quote, 80) : note.title();
            found.add(Map.of("id", note.id(), "title", title, "quote", quote));
            if (encode(Map.of("ok", true, "notes", found)).length() > MAX_RESULT) {
                found.removeLast();
                if (trace == null) break;
                full = true;
                continue;
            }
            remember(noteVersions, note.id(), note.version());
            if (citations.putIfAbsent(note.id(), new Citation(note.id(), note.version(), title, quote)) == null && ref != null) {
                citationChunks.put(note.id(), ref);
            }
            if (ref != null) selected.add(ref);
            candidate(note.id(), "note", title);
        }
        steps.add(new AgentStep("search_notes", "Найдено заметок: " + found.size(), true));
        var encoded = encode(Map.of("ok", true, "notes", found));
        if (trace != null) {
            retrieved = hits;
            selectedContext = selected;
        }
        return encoded;
    }

    private String tasks(String name, JsonNode args) {
        fields(args, TASK_FILTERS);
        var noteId = uuid(args, "noteId");
        if (noteId != null) linked(noteId);
        var due = date(args);
        var filter = new TaskStore.AgentFilter(text(args, "query", 1000, false), noteId, bool(args, "done"),
                due, priority(args));
        if (name.equals("count_tasks")) {
            long count = tasks.agentTasks(owner, filter, null);
            steps.add(new AgentStep(name, "Всего задач по фильтру: " + count, true));
            return encode(Map.of("ok", true, "count", count));
        }
        var found = new ArrayList<Map<String, Object>>();
        var notes = new HashSet<UUID>();
        // Account for JSON escaping without re-serializing all previous pages for every row.
        class Budget {
            int remaining = MAX_RESULT;
            boolean fits(long total, Map<String, Object> item) {
                if (found.isEmpty()) remaining -= encode(Map.of("ok", true, "count", total, "tasks", List.of())).length();
                else remaining--; // comma
                remaining -= encode(item).length();
                return remaining >= 0;
            }
        }
        var budget = new Budget();
        long count = tasks.agentTasks(owner, filter, (total, task) -> {
            checkCancelled();
            var item = new LinkedHashMap<String, Object>();
            item.put("id", task.id());
            item.put("title", task.title());
            if (task.dueDate() != null) item.put("dueDate", task.dueDate());
            item.put("done", task.done());
            item.put("priority", task.priority());
            if (task.noteId() != null) item.put("noteId", task.noteId());
            if (!budget.fits(total, item)) return false;
            found.add(item);
            if (task.noteId() != null) notes.add(task.noteId());
            remember(taskVersions, task.id(), task.version());
            candidate(task.id(), "task", task.title());
            return true;
        });
        for (var id : notes) {
            checkCancelled();
            linked(id);
        }
        steps.add(new AgentStep(name, "Показано задач: " + found.size() + " из " + count, true));
        return encode(Map.of("ok", true, "count", count, "tasks", found));
    }

    private static boolean knownTool(String name) {
        return WRITES.contains(name) || name.equals("list_tasks") || name.equals("count_tasks") || name.equals("search_notes");
    }

    private String draftNote(JsonNode args) {
        fields(args, Set.of("title", "text", "tasks"));
        var items = args.path("tasks");
        if (!items.isArray() || items.size() > 10) throw ApiFailure.invalid();
        var titles = new ArrayList<String>();
        for (var item : items) {
            if (!item.isObject()) throw ApiFailure.invalid();
            fields(item, Set.of("title"));
            titles.add(required(text(item, "title", 2000, false)));
        }
        var edit = new AgentNoteEdit(required(text(args, "title", 500, false)),
                required(text(args, "text", brain.NoteRules.MAX_TEXT, false)), titles);
        var note = new AgentNoteDraft(UUID.randomUUID(), edit.title(), edit.text());
        var changes = AgentProposals.noteTasks(note.id(), edit).stream()
                .map(task -> new AgentChange(AgentAction.CREATE_TASK, UUID.randomUUID(), task, null)).toList();
        proposal = new AgentProposal(UUID.randomUUID(), AgentAction.CREATE_NOTE, null, null,
                Instant.now().plus(AgentProposals.TTL), null, changes, note);
        steps.add(new AgentStep("create_note", "Подготовлена заметка. Связанных задач: " + changes.size()
                + ". Требуется подтверждение.", true));
        return encode(Map.of("ok", true, "pending", true));
    }

    private String draft(String name, JsonNode args) {
        var changes = new ArrayList<AgentChange>();
        if (name.equals("batch_tasks")) {
            fields(args, Set.of("action", "items"));
            var action = required(text(args, "action", 20, false));
            var items = args.path("items");
            if (!(action.equals("create_task") || action.equals("update_task")) || !items.isArray()
                    || items.size() < 2 || items.size() > 10) throw ApiFailure.invalid();
            for (var item : items) {
                checkCancelled();
                if (!item.isObject()) throw ApiFailure.invalid();
                var next = change(action, item);
                if (changes.stream().anyMatch(c -> c.taskId().equals(next.taskId())
                        || next.before() == null && c.after().equals(next.after()))) throw ApiFailure.invalid();
                changes.add(next);
            }
        } else changes.add(change(name, args));

        // Publish only after validating every member. A group has one expiry and one decision.
        var first = changes.getFirst();
        proposal = new AgentProposal(UUID.randomUUID(), first.action(), first.taskId(), first.after(),
                Instant.now().plus(AgentProposals.TTL), first.before(), changes.size() == 1 ? null : List.copyOf(changes));
        steps.add(new AgentStep(name, changes.size() == 1 ? "Подготовлено изменение. Требуется подтверждение."
                : "Подготовлено изменений: " + changes.size() + ". Требуется подтверждение.", true));
        return encode(Map.of("ok", true, "pending", true));
    }

    private AgentChange change(String name, JsonNode args) {
        boolean create = name.equals("create_task");
        fields(args, create ? Set.of("title", "description", "dueDate", "priority", "noteId")
                : Set.of("taskId", "title", "description", "dueDate", "priority", "done"));
        var title = text(args, "title", 2000, false);
        var description = text(args, "description", 10_000, true);
        var due = text(args, "dueDate", 10, false);
        var priority = priority(args);
        var done = bool(args, "done");
        UUID taskId;
        UserTask before = null;
        TaskWrite after;
        if (create) {
            var noteId = uuid(args, "noteId");
            if (noteId != null && !known(noteVersions, noteId)) throw ApiFailure.invalid();
            linked(noteId);
            taskId = UUID.randomUUID();
            after = new TaskWrite(0L, required(title), description, due, valueOr(priority, TaskPriority.NORMAL), false, noteId);
        } else {
            taskId = required(uuid(args, "taskId"));
            if (args.size() == 1 || !known(taskVersions, taskId)) throw ApiFailure.invalid();
            before = tasks.agentTask(owner, taskId);
            if (before == null) throw ApiFailure.missing();
            linked(before.noteId());
            remember(taskVersions, before.id(), before.version());
            after = new TaskWrite(before.version(), valueOr(title, before.title()), valueOr(description, before.description()),
                    valueOr(due, before.dueDate()), valueOr(priority, before.priority()), valueOr(done, before.done()), before.noteId());
        }
        TaskStore.validate(after);
        return new AgentChange(create ? AgentAction.CREATE_TASK : AgentAction.UPDATE_TASK, taskId, after, before);
    }

    private void linked(UUID noteId) {
        if (noteId == null) return;
        var note = sources.publicNote(owner, noteId);
        if (note == null) throw ApiFailure.missing();
        remember(noteVersions, note.id(), note.version());
    }

    private boolean known(Map<UUID, Long> versions, UUID id) {
        return versions.containsKey(id) || userInput.contains(id.toString());
    }

    private void candidate(UUID id, String kind, String title) {
        if (candidates.size() < 12) candidates.putIfAbsent(id, new Candidate(id, kind, clip(title, 100)));
    }

    List<Candidate> candidates() { return List.copyOf(candidates.values()); }

    private static void remember(Map<UUID, Long> versions, UUID id, long revision) {
        var old = versions.putIfAbsent(id, revision);
        if (old != null && old != revision) throw ApiFailure.conflict(null);
    }

    static String clip(String value, int max) {
        if (value.length() <= max) return value;
        return value.substring(0, Character.isHighSurrogate(value.charAt(max - 1)) ? max - 1 : max);
    }

    private static void fields(JsonNode node, Set<String> allowed) {
        var names = node.fieldNames();
        while (names.hasNext()) if (!allowed.contains(names.next())) throw ApiFailure.invalid();
    }

    private static String text(JsonNode args, String field, int max, boolean allowBlank) {
        var value = args.get(field);
        if (value == null) return null;
        if (!value.isTextual() || !NoteValidation.storable(value.textValue(), max)
                || !allowBlank && value.textValue().isBlank()) throw ApiFailure.invalid();
        return value.textValue();
    }

    private static Boolean bool(JsonNode args, String field) {
        var value = args.get(field);
        if (value == null) return null;
        if (!value.isBoolean()) throw ApiFailure.invalid();
        return value.booleanValue();
    }

    private static LocalDate date(JsonNode args) {
        var due = text(args, "dueDate", 10, false);
        return due == null ? null : TaskStore.date(due);
    }

    private static UUID uuid(JsonNode args, String field) {
        var value = text(args, field, 36, false);
        if (value == null) return null;
        var id = UUID.fromString(value);
        if (!id.toString().equalsIgnoreCase(value)) throw ApiFailure.invalid();
        return id;
    }

    private static TaskPriority priority(JsonNode args) {
        var value = text(args, "priority", 6, false);
        return value == null ? null : TaskPriority.valueOf(value);
    }

    private static <T> T required(T value) {
        if (value == null) throw ApiFailure.invalid();
        return value;
    }

    private static <T> T valueOr(T value, T fallback) { return value == null ? fallback : value; }

    private String encode(Object value) {
        try { return json.writeValueAsString(value); }
        catch (JsonProcessingException e) { throw new IllegalStateException("Cannot encode tool result", e); }
    }

    AgentSources.Versions versions() { return new AgentSources.Versions(Map.copyOf(noteVersions), Map.copyOf(taskVersions)); }
    AgentProposal proposal() { return proposal; }
    boolean failed() { return failed; }
    List<AgentStep> steps() { return List.copyOf(steps); }
    List<Citation> citations() { return List.copyOf(citations.values()); }
}
