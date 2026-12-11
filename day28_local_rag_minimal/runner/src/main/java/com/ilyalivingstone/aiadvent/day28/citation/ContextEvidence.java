package com.ilyalivingstone.aiadvent.day28.citation;

import com.ilyalivingstone.aiadvent.day28.retrieval.RetrievalHit;
import com.ilyalivingstone.aiadvent.day28.retrieval.Scores;

import java.util.List;

/**
 * Evidence слабого контекста (контракт §4.3, §8.1).
 *
 * <p>{@code contextSimilarity = max(vector_similarity)} по финальному
 * контексту, {@code 0} при пустом контексте. Порог сравнивается со
 * значением, округлённым до 6 знаков; слабый контекст — строго
 * {@code contextSimilarity < abstainThreshold}. Gold/trap здесь не читаются.</p>
 */
public record ContextEvidence(
        double contextSimilarity,
        int chunkCount,
        double abstainThreshold,
        String abstainEvidence) {

    public static final String STRONG = "strong_context";
    public static final String WEAK = "weak_context";
    public static final String EMPTY = "empty_context";

    public ContextEvidence {
        if (!Double.isFinite(contextSimilarity) || contextSimilarity < -1.0
                || contextSimilarity > 1.0) {
            throw new IllegalArgumentException("contextSimilarity вне [-1,1]: " + contextSimilarity);
        }
        if (!Double.isFinite(abstainThreshold) || abstainThreshold < 0.0
                || abstainThreshold > 1.0) {
            throw new IllegalArgumentException("abstainThreshold вне [0,1]: " + abstainThreshold);
        }
    }

    /**
     * @param hits     финальный контекст в retrieval-порядке; может быть пустым
     * @param threshold abstainThreshold из конфига (не {@code null})
     */
    public static ContextEvidence of(List<RetrievalHit> hits, double threshold) {
        if (!Double.isFinite(threshold) || threshold < 0.0 || threshold > 1.0) {
            throw new IllegalArgumentException("abstainThreshold должен быть в [0,1]: " + threshold);
        }
        double max = Double.NEGATIVE_INFINITY;
        for (RetrievalHit hit : hits) {
            max = Math.max(max, hit.vectorSimilarity());
        }
        String evidence;
        if (hits.isEmpty()) {
            evidence = EMPTY;
        } else if (Scores.round6(max) < threshold) {
            evidence = WEAK;
        } else {
            evidence = STRONG;
        }
        double similarity = hits.isEmpty() ? 0.0 : Scores.round6(max);
        return new ContextEvidence(similarity, hits.size(), threshold, evidence);
    }

    public boolean isWeak() {
        return WEAK.equals(abstainEvidence);
    }

    public boolean isEmpty() {
        return EMPTY.equals(abstainEvidence);
    }

    /** Слабый контекст или пустая выдача — принудительный abstain до генерации. */
    public boolean requiresAbstain() {
        return isWeak() || isEmpty();
    }
}
