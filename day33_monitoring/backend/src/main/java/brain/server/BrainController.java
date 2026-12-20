package brain.server;

import brain.Knowledge;
import brain.api.*;
import java.util.List;
import java.util.UUID;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;

@RestController
class BrainController implements NotesApi, KnowledgeApi, TasksApi {
    private final NoteStore notes;
    private final TaskStore tasks;
    private final ObjectProvider<Knowledge> knowledge;
    private final Streams streams;
    private final LlmGuard llm;
    private final Info info;

    BrainController(NoteStore notes, TaskStore tasks, ObjectProvider<Knowledge> knowledge, Streams streams, LlmGuard llm,
                    @Value("${brain.version}") String version) {
        this.notes = notes;
        this.tasks = tasks;
        this.knowledge = knowledge;
        this.streams = streams;
        this.llm = llm;
        this.info = new Info("UP", version);
    }

    @Override public Info health() { return info; }
    @Override public Info version() { return info; }
    @Override public Note getNote(UUID id) { return notes.get(ApiSecurity.owner(), id); }
    @Override public Note saveNote(UUID id, UUID key, NoteWrite body) { return notes.save(ApiSecurity.owner(), id, key, body); }
    @Override public Change deleteNote(UUID id, UUID key, Long base) { return notes.delete(ApiSecurity.owner(), id, key, base); }
    @Override public Note retryNote(UUID id, UUID key, Long base) { return notes.retry(ApiSecurity.owner(), id, key, base); }
    @Override public Page sync(Long after) { return notes.sync(ApiSecurity.owner(), after); }
    @Override public SseEmitter events() { return streams.watch(ApiSecurity.owner()); }
    @Override public List<UserTask> listTasks() { return tasks.list(ApiSecurity.owner()); }
    @Override public UserTask putTask(UUID id, UUID key, TaskWrite body) { return tasks.save(ApiSecurity.owner(), id, key, body); }
    @Override public Info deleteTask(UUID id, Long base, UUID key) { return tasks.delete(ApiSecurity.owner(), id, key, base); }

    @Override public List<Hit> search(Search body) {
        if (body.query().isBlank() || !NoteValidation.storable(body.query(), 1000)
                || (body.limit() != null && (body.limit() < 1 || body.limit() > 100))) throw ApiFailure.invalid();
        validate(body.filters());
        return ai().search(ApiSecurity.owner(), body);
    }

    @Override public List<Hit> related(UUID id) {
        UUID owner = ApiSecurity.owner();
        var note = notes.get(owner, id);
        if (note.privateNote()) return List.of();
        return ai().related(owner, id);
    }

    @Override public SseEmitter chat(Question body) {
        if (body.question().isBlank() || !NoteValidation.storable(body.question(), 4000)) throw ApiFailure.invalid();
        validate(body.filters());
        UUID owner = ApiSecurity.owner();
        llm.requested(LlmGuard.Operation.rag_answer);
        llm.admitUser(owner);
        return streams.chat((emit, cancelled) -> ai().chat(owner, body, emit, cancelled));
    }

    @Override public List<ChatMessage> history(UUID threadId) { return ai().history(ApiSecurity.owner(), threadId); }

    private Knowledge ai() {
        var ai = knowledge.getIfAvailable();
        if (ai == null) throw ApiFailure.unavailable();
        return ai;
    }

    static void validate(Filters filters) {
        if (filters == null) return;
        if (!NoteValidation.storable(filters.category(), 200) || (filters.tags() != null && !NoteValidation.tags(filters.tags()))
                || (filters.from() != null && filters.to() != null && filters.from().isAfter(filters.to()))) throw ApiFailure.invalid();
    }
}
