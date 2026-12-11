package com.ilyalivingstone.aiadvent.day28.service;

import com.ilyalivingstone.aiadvent.day28.citation.ContextEvidence;
import com.ilyalivingstone.aiadvent.day28.retrieval.IndexInfo;
import com.ilyalivingstone.aiadvent.day28.retrieval.RetrievalHit;

import java.time.Instant;
import java.util.List;

/** Результат ручного {@code POST /context}: top-K + evidence слабого контекста. */
public record ContextResult(
        Instant generatedAt,
        IndexInfo index,
        int topK,
        ContextEvidence evidence,
        List<RetrievalHit> hits,
        long durationMs) {

    public ContextResult {
        hits = List.copyOf(hits);
    }
}
