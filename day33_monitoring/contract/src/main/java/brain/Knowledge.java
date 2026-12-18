package brain;

import brain.api.*;
import java.util.List;
import java.util.UUID;
import java.util.function.BooleanSupplier;
import java.util.function.Consumer;

/** AI implements this port. Backend owns authentication, HTTP/SSE and job retries. */
public interface Knowledge {
    /** searchTerms are retrieval hints only, never source text, citations or public note fields. */
    record Enrichment(String title, String summary, List<String> tags, String category, List<Todo> tasks,
                      List<String> searchTerms) {
        public Enrichment(String title, String summary, List<String> tags, String category, List<Todo> tasks) {
            this(title, summary, tags, category, tasks, List.of());
        }
    }

    /** Outside the write transaction. AI stores versioned chunks, never mutates the source note. */
    Enrichment process(UUID owner, Note note);

    /** Synchronous in backend write transaction before replacement/deletion; also purge derived history. */
    void forget(UUID owner, UUID id);

    List<Hit> search(UUID owner, Search request);
    List<Hit> related(UUID owner, UUID id);
    List<ChatMessage> history(UUID owner, UUID threadId);

    /** Blocking. Emit source/delta only; backend emits terminal done/error. */
    void chat(UUID owner, Question request, Consumer<StreamEvent> emit, BooleanSupplier cancelled);
}
