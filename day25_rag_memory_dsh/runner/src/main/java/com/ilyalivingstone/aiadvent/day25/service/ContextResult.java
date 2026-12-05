package com.ilyalivingstone.aiadvent.day25.service;

import com.ilyalivingstone.aiadvent.day25.retrieval.IndexInfo;
import com.ilyalivingstone.aiadvent.day25.retrieval.RetrievalHit;

import java.time.Instant;
import java.util.List;

/**
 * Результат {@code POST /context}: top-K с точным текстом чанков и
 * {@code contextSimilarity} для Host-side weak-context guard.
 * Threshold-фильтрации и реранка здесь нет.
 */
public record ContextResult(
        Instant generatedAt,
        IndexInfo index,
        int topK,
        double contextSimilarity,
        List<RetrievalHit> hits,
        long durationMs) {

    public ContextResult {
        hits = List.copyOf(hits);
    }
}
