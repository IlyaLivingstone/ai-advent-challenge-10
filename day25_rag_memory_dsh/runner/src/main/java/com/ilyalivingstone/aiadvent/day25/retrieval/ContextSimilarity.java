package com.ilyalivingstone.aiadvent.day25.retrieval;

import java.util.List;

/**
 * Similarity-best evidence восстановленного контекста (контракт §6.2).
 *
 * <p>{@code contextSimilarity = max(vector_similarity)} по финальному top-K,
 * {@code 0.0} при пустой выдаче. Java публикует только это значение: решение
 * {@code weakContext} принимает Host сравнением с {@code abstainThreshold},
 * retrieval не фильтрует чанки по порогу и не читает gold.</p>
 */
public final class ContextSimilarity {

    private ContextSimilarity() {
    }

    /** @param hits финальный контекст в retrieval-порядке; может быть пустым */
    public static double of(List<RetrievalHit> hits) {
        if (hits == null || hits.isEmpty()) {
            return 0.0;
        }
        double max = Double.NEGATIVE_INFINITY;
        for (RetrievalHit hit : hits) {
            max = Math.max(max, hit.vectorSimilarity());
        }
        return Scores.round6(max);
    }
}
