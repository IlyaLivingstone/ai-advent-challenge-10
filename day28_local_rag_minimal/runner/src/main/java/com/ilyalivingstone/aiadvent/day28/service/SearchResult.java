package com.ilyalivingstone.aiadvent.day28.service;

import com.ilyalivingstone.aiadvent.day28.retrieval.IndexInfo;
import com.ilyalivingstone.aiadvent.day28.retrieval.RetrievalHit;

import java.time.Instant;
import java.util.List;

/** Результат диагностического {@code POST /search} (без текста чанков). */
public record SearchResult(
        Instant generatedAt,
        IndexInfo index,
        int topK,
        List<RetrievalHit> hits,
        long durationMs) {

    public SearchResult {
        hits = List.copyOf(hits);
    }
}
