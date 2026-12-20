package brain;

import brain.api.*;
import java.util.List;
import java.util.UUID;
import java.util.function.BooleanSupplier;
import java.util.function.Consumer;

/** AI implements this port. Backend owns authentication, HTTP/SSE and job retries. */
public interface Knowledge {
    /** Neither hint list is evidence. Speculative contextTerms are for exact library lookup only. */
    record Enrichment(String title, String summary, List<String> tags, String category, List<Todo> tasks,
                      List<String> searchTerms, List<String> contextTerms) {
        public Enrichment(String title, String summary, List<String> tags, String category, List<Todo> tasks,
                          List<String> searchTerms) {
            this(title, summary, tags, category, tasks, searchTerms, List.of());
        }
        public Enrichment(String title, String summary, List<String> tags, String category, List<Todo> tasks) {
            this(title, summary, tags, category, tasks, List.of());
        }
    }

    /** Outside the write transaction. AI stores versioned chunks, never mutates the source note. */
    Enrichment process(UUID owner, Note note);

    /** Synchronous in backend write transaction before replacement/deletion; also purge derived history. */
    void forget(UUID owner, UUID id);

    List<Hit> search(UUID owner, Search request);
    /** The optional ref identifies the exact indexed passage used for this hit, never inferred from its excerpt. */
    record SearchEvidence(Hit hit, ChunkRef chunk) {}
    default List<SearchEvidence> searchEvidence(UUID owner, Search request) {
        return search(owner, request).stream().map(hit -> new SearchEvidence(hit, null)).toList();
    }
    List<Hit> related(UUID owner, UUID id);
    List<ChatMessage> history(UUID owner, UUID threadId);

    /** Blocking. Emit source/delta only; backend emits terminal done/error. */
    void chat(UUID owner, Question request, Consumer<StreamEvent> emit, BooleanSupplier cancelled);
}
