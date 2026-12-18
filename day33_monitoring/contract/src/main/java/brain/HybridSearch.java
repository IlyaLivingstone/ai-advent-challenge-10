package brain;

import java.time.LocalDate;
import java.util.List;
import java.util.UUID;

/** Interactive library search only. Chat retrieval and the legacy search API are separate. */
public interface HybridSearch {
    record Query(String query, String scope, String filter, LocalDate today) {}
    record Match(UUID id, double semantic, boolean lexical) {}

    List<Match> search(UUID owner, Query request);
    void indexNextTask();
}
