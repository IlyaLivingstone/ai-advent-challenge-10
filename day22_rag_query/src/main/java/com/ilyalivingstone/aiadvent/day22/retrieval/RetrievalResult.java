package com.ilyalivingstone.aiadvent.day22.retrieval;

import java.util.List;

/**
 * Результат одного поиска для CLI/evidence: запрос, индекс, top-k, хиты и
 * время выполнения. Текст чанков лежит в {@link SearchHit#text()}.
 */
public record RetrievalResult(
        String query,
        String indexId,
        int topK,
        List<SearchHit> hits,
        long durationMs) {

    public RetrievalResult {
        query = query == null ? "" : query;
        hits = List.copyOf(hits);
    }
}
