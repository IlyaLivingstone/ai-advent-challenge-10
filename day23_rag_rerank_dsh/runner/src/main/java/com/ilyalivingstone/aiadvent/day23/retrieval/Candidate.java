package com.ilyalivingstone.aiadvent.day23.retrieval;

import java.util.Objects;

/**
 * Кандидат первого этапа: Lucene doc + оценки веток. Текст чанка здесь не
 * хранится — метаданные подтягиваются только для финальной выдачи.
 */
final class Candidate {

    private final String chunkId;
    private final int docId;
    private Integer bm25Rank;
    private Double bm25Score;
    private Integer vectorRank;
    private Double vectorScore;
    private double rrfScore;
    private boolean rrfApplied;
    private Double rerankScore;

    Candidate(String chunkId, int docId) {
        this.chunkId = Objects.requireNonNull(chunkId, "chunkId");
        this.docId = docId;
    }

    String chunkId() {
        return chunkId;
    }

    int docId() {
        return docId;
    }

    Integer bm25Rank() {
        return bm25Rank;
    }

    void bm25Rank(Integer value) {
        this.bm25Rank = value;
    }

    Double bm25Score() {
        return bm25Score;
    }

    void bm25Score(Double value) {
        this.bm25Score = value;
    }

    Integer vectorRank() {
        return vectorRank;
    }

    void vectorRank(Integer value) {
        this.vectorRank = value;
    }

    Double vectorScore() {
        return vectorScore;
    }

    void vectorScore(Double value) {
        this.vectorScore = value;
    }

    double rrfScore() {
        return rrfScore;
    }

    /** RRF только для hybrid: null для kNN-only/BM25-only пайплайнов. */
    Double rrfScoreOrNull() {
        return rrfApplied ? rrfScore : null;
    }

    void addRrf(double value) {
        this.rrfScore += value;
        this.rrfApplied = true;
    }

    Double rerankScore() {
        return rerankScore;
    }

    void rerankScore(Double value) {
        this.rerankScore = value;
    }

    /** vector_similarity = 2*score-1 (6 знаков) или {@code null} без kNN-ветки. */
    Double vectorSimilarity() {
        if (vectorScore == null) {
            return null;
        }
        return Scores.similarityFromLuceneScore(vectorScore);
    }

    /** Сравнение для детерминированного порядка кандидатов. */
    static int compareDescNullsLast(Double left, Double right) {
        if (left == null && right == null) {
            return 0;
        }
        if (left == null) {
            return 1;
        }
        if (right == null) {
            return -1;
        }
        return Double.compare(right, left);
    }
}
