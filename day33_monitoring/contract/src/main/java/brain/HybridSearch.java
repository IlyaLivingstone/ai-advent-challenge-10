package brain;

import java.time.LocalDate;
import java.util.List;
import java.util.UUID;

/** Interactive ranking and local maintenance of the shared retrieval index. */
public interface HybridSearch {
    record Query(String query, String scope, String filter, LocalDate today) {}
    record Match(UUID id, double semantic, boolean lexical) {}

    List<Match> search(UUID owner, Query request);
    void indexNextTask();
    default void indexNextNote() {}
}
