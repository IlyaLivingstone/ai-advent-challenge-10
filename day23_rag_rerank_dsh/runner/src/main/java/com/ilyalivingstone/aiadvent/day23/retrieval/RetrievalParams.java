package com.ilyalivingstone.aiadvent.day23.retrieval;

/**
 * Параметры матрицы Day 23 (контракт, раздел 3.2).
 *
 * <p>Инвариант: {@code postTopK <= preTopK <= candidatePool}. Пороговое
 * значение может быть {@code null} — это выключенный фильтр, а не ноль.
 * {@code rrfK} зафиксирован контрактом (60) и не входит в пользовательский
 * patch.</p>
 */
public record RetrievalParams(
        int candidatePool,
        int preTopK,
        int postTopK,
        Double similarityThreshold,
        int rrfK) {

    public static final int DEFAULT_CANDIDATE_POOL = 50;
    public static final int DEFAULT_PRE_TOP_K = 10;
    public static final int DEFAULT_POST_TOP_K = 5;
    public static final double DEFAULT_SIMILARITY_THRESHOLD = 0.35;
    public static final int RRF_K = 60;

    public static final int MIN_CANDIDATE_POOL = 1;
    public static final int MAX_CANDIDATE_POOL = 200;
    public static final int MIN_TOP_K = 1;
    public static final int MAX_PRE_TOP_K = 20;
    public static final int MAX_POST_TOP_K = 20;
    public static final int MAX_SEARCH_TOP_K = 20;

    public RetrievalParams {
        requireRange("candidatePool", candidatePool, MIN_CANDIDATE_POOL, MAX_CANDIDATE_POOL);
        requireRange("preTopK", preTopK, MIN_TOP_K, MAX_PRE_TOP_K);
        requireRange("postTopK", postTopK, MIN_TOP_K, MAX_POST_TOP_K);
        if (preTopK > candidatePool) {
            throw new IllegalArgumentException("preTopK (" + preTopK
                    + ") должен быть <= candidatePool (" + candidatePool + ")");
        }
        if (postTopK > preTopK) {
            throw new IllegalArgumentException("postTopK (" + postTopK
                    + ") должен быть <= preTopK (" + preTopK + ")");
        }
        if (similarityThreshold != null) {
            if (!Double.isFinite(similarityThreshold)
                    || similarityThreshold < 0.0 || similarityThreshold > 1.0) {
                throw new IllegalArgumentException("similarityThreshold должен быть числом в [0,1] "
                        + "или null, получено " + similarityThreshold);
            }
        }
        if (rrfK != RRF_K) {
            throw new IllegalArgumentException("rrfK зафиксирован контрактом: " + RRF_K
                    + ", получено " + rrfK);
        }
    }

    public static RetrievalParams defaults() {
        return new RetrievalParams(DEFAULT_CANDIDATE_POOL, DEFAULT_PRE_TOP_K,
                DEFAULT_POST_TOP_K, DEFAULT_SIMILARITY_THRESHOLD, RRF_K);
    }

    /** Параметры для диагностического {@code /search}: top_k = размер выдачи. */
    public static RetrievalParams forSearch(int topK, Double threshold) {
        requireRange("top_k", topK, MIN_TOP_K, MAX_SEARCH_TOP_K);
        int pool = Math.max(DEFAULT_CANDIDATE_POOL, topK);
        return new RetrievalParams(pool, topK, topK, threshold, RRF_K);
    }

    public boolean thresholdEnabled() {
        return similarityThreshold != null;
    }

    /** Порог включён и вариант — V2 (только там он применяется к выдаче). */
    public boolean filterActive(Variant variant) {
        return variant == Variant.VECTOR_FILTER_RERANK && thresholdEnabled();
    }

    private static void requireRange(String name, int value, int min, int max) {
        if (value < min || value > max) {
            throw new IllegalArgumentException(name + " должен быть в диапазоне "
                    + min + ".." + max + ", получено " + value);
        }
    }
}
