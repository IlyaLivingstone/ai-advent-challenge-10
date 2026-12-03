package com.ilyalivingstone.aiadvent.day23.matrix;

import com.ilyalivingstone.aiadvent.day23.retrieval.RetrievalHit;
import com.ilyalivingstone.aiadvent.day23.retrieval.RetrievalParams;

import java.time.Instant;
import java.util.List;

/** Результат диагностического {@code POST /search} (пайплайн {@code vector}). */
public record SearchResult(
        Instant generatedAt,
        IndexInfo index,
        RetrievalParams params,
        int topK,
        List<RetrievalHit> hits,
        long durationMs) {

    public SearchResult {
        hits = List.copyOf(hits);
    }
}
