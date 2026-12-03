package com.ilyalivingstone.aiadvent.day23.retrieval;

import java.util.Objects;

/**
 * Один чанк после вариантного этапа и {@code postTopK}.
 *
 * <p>{@link #text()} — приватный текст чанка. Он нужен heuristic rerank
 * внутри Java и явно сериализуется только для ручного {@code /context};
 * остальные сериализаторы его не перечисляют, а {@link #toString()} текст не
 * печатает.</p>
 */
public record RetrievalHit(
        String chunkId,
        String file,
        String section,
        String title,
        String text,
        int startLine,
        int endLine,
        Double vectorScore,
        Double vectorSimilarity,
        Integer bm25Rank,
        Double bm25Score,
        Integer vectorRank,
        Double rrfScore,
        Double rerankScore,
        boolean passesThreshold) {

    public RetrievalHit {
        Objects.requireNonNull(chunkId, "chunkId");
        Objects.requireNonNull(file, "file");
        Objects.requireNonNull(text, "text");
        if (startLine < 1 || endLine < startLine) {
            throw new IllegalArgumentException("некорректный диапазон строк " + startLine + "-" + endLine);
        }
    }

    public String lines() {
        return startLine + "-" + endLine;
    }

    /** Безопасное представление: приватный текст не печатается. */
    @Override
    public String toString() {
        return "RetrievalHit[chunkId=" + chunkId
                + ", file=" + file
                + ", section=" + section
                + ", lines=" + lines()
                + ", vectorSimilarity=" + vectorSimilarity
                + ", bm25Score=" + bm25Score
                + ", vectorRank=" + vectorRank
                + ", rrfScore=" + rrfScore
                + ", rerankScore=" + rerankScore
                + ", passesThreshold=" + passesThreshold
                + ']';
    }
}
