package com.ilyalivingstone.aiadvent.day22.retrieval;

/**
 * Параметры гибридного retrieval.
 *
 * <p>Defaults соответствуют контракту Day 22: top-k=5, candidate pool=50,
 * RRF k=60, включены обе ветки, целостность индекса проверяется.
 * {@code allowFixtureIndex} разрешает {@code embedder=hash-*}: это только
 * offline-тесты, приёмочный прогон на fixture запрещён.</p>
 */
public record RetrievalConfig(
        int topK,
        int candidatePool,
        int rrfK,
        boolean bm25,
        boolean knn,
        boolean verifyIntegrity,
        boolean allowFixtureIndex) {

    public static final int DEFAULT_TOP_K = 5;
    public static final int DEFAULT_CANDIDATE_POOL = 50;
    public static final int DEFAULT_RRF_K = 60;
    public static final int MAX_TOP_K = 20;

    public RetrievalConfig {
        if (topK < 1) {
            throw new IllegalArgumentException("topK должен быть >= 1, получено " + topK);
        }
        if (candidatePool < topK) {
            throw new IllegalArgumentException("candidatePool (" + candidatePool
                    + ") должен быть >= topK (" + topK + ")");
        }
        if (rrfK < 1) {
            throw new IllegalArgumentException("rrfK должен быть >= 1, получено " + rrfK);
        }
        if (!bm25 && !knn) {
            throw new IllegalArgumentException("хотя бы одна ветка поиска (bm25/knn) должна быть включена");
        }
    }

    public static RetrievalConfig defaults() {
        return new RetrievalConfig(DEFAULT_TOP_K, DEFAULT_CANDIDATE_POOL, DEFAULT_RRF_K,
                true, true, true, false);
    }

    public RetrievalConfig withTopK(int value) {
        return new RetrievalConfig(value, Math.max(candidatePool, value), rrfK,
                bm25, knn, verifyIntegrity, allowFixtureIndex);
    }

    public RetrievalConfig withCandidatePool(int value) {
        return new RetrievalConfig(topK, value, rrfK, bm25, knn, verifyIntegrity, allowFixtureIndex);
    }

    public RetrievalConfig withRrfK(int value) {
        return new RetrievalConfig(topK, candidatePool, value, bm25, knn, verifyIntegrity, allowFixtureIndex);
    }

    public RetrievalConfig withBm25(boolean value) {
        return new RetrievalConfig(topK, candidatePool, rrfK, value, knn, verifyIntegrity, allowFixtureIndex);
    }

    public RetrievalConfig withKnn(boolean value) {
        return new RetrievalConfig(topK, candidatePool, rrfK, bm25, value, verifyIntegrity, allowFixtureIndex);
    }

    public RetrievalConfig withVerifyIntegrity(boolean value) {
        return new RetrievalConfig(topK, candidatePool, rrfK, bm25, knn, value, allowFixtureIndex);
    }

    public RetrievalConfig withAllowFixtureIndex(boolean value) {
        return new RetrievalConfig(topK, candidatePool, rrfK, bm25, knn, verifyIntegrity, value);
    }
}
