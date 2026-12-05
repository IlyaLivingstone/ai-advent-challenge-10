package com.ilyalivingstone.aiadvent.day25.service;

import com.ilyalivingstone.aiadvent.day25.retrieval.RetrievalHit;

import java.util.List;
import java.util.Objects;

/**
 * Одна сторона сравнения raw/restored (контракт §9.1, §10.5).
 *
 * <p>{@link #hits()} — только ids/метаданные выдачи, без текста чанков.
 * Если required пуст, {@code firstRequiredRank}/{@code hitAtTopK}/
 * {@code coverageAtTopK}/{@code mrr} равны {@code null}.</p>
 */
public record CompareSide(
        List<RetrievalHit> hits,
        List<Integer> requiredRanks,
        Integer firstRequiredRank,
        Boolean hitAtTopK,
        Boolean coverageAtTopK,
        Double mrr,
        int noiseCount,
        double noiseRatio) {

    public CompareSide {
        hits = List.copyOf(Objects.requireNonNull(hits, "hits"));
        requiredRanks = List.copyOf(Objects.requireNonNull(requiredRanks, "requiredRanks"));
        if (noiseCount < 0) {
            throw new IllegalArgumentException("noiseCount < 0: " + noiseCount);
        }
        if (!Double.isFinite(noiseRatio) || noiseRatio < 0.0 || noiseRatio > 1.0) {
            throw new IllegalArgumentException("noiseRatio вне [0,1]: " + noiseRatio);
        }
        boolean metricsPresent = hitAtTopK != null;
        if (metricsPresent != (coverageAtTopK != null) || metricsPresent != (mrr != null)
                || metricsPresent != (firstRequiredRank != null)) {
            throw new IllegalArgumentException(
                    "firstRequiredRank/hitAtTopK/coverageAtTopK/mrr должны быть null или заданы вместе");
        }
        if (mrr != null && (!Double.isFinite(mrr) || mrr < 0.0 || mrr > 1.0)) {
            throw new IllegalArgumentException("mrr вне [0,1]: " + mrr);
        }
    }
}
