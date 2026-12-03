package com.ilyalivingstone.aiadvent.day23.matrix;

import com.ilyalivingstone.aiadvent.day23.retrieval.RetrievalHit;
import com.ilyalivingstone.aiadvent.day23.retrieval.RetrievalParams;
import com.ilyalivingstone.aiadvent.day23.retrieval.Variant;

import java.time.Instant;
import java.util.List;

/** Результат ручного {@code POST /context} без gold и без эхо запросов. */
public record ContextResult(
        Instant generatedAt,
        IndexInfo index,
        Variant variant,
        boolean rewritten,
        RetrievalParams params,
        List<RetrievalHit> hits,
        long durationMs) {

    public ContextResult {
        hits = List.copyOf(hits);
    }
}
