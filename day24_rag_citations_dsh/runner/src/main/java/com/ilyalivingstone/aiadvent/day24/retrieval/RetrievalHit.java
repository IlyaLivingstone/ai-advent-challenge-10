package com.ilyalivingstone.aiadvent.day24.retrieval;

import java.util.Objects;

/**
 * Один чанк финального Day 24-контекста.
 *
 * <p>{@link #text()} — приватный текст чанка. Он явно сериализуется только
 * для ручного {@code POST /context}; {@code /search} его не возвращает.
 * {@link #toString()} текст не печатает.</p>
 */
public record RetrievalHit(
        String chunkId,
        String file,
        String section,
        String text,
        int startLine,
        int endLine,
        double vectorScore,
        double vectorSimilarity) {

    public RetrievalHit {
        Objects.requireNonNull(chunkId, "chunkId");
        Objects.requireNonNull(file, "file");
        Objects.requireNonNull(text, "text");
        if (startLine < 1 || endLine < startLine) {
            throw new IllegalArgumentException("некорректный диапазон строк "
                    + startLine + "-" + endLine + " у чанка " + chunkId);
        }
        if (!Double.isFinite(vectorScore) || !Double.isFinite(vectorSimilarity)) {
            throw new IllegalArgumentException("нечисловая оценка у чанка " + chunkId);
        }
    }

    public String lines() {
        return startLine + "-" + endLine;
    }

    public ChunkView view() {
        return new ChunkView(chunkId, file, section, text, startLine, endLine);
    }

    /** Безопасное представление: приватный текст не печатается. */
    @Override
    public String toString() {
        return "RetrievalHit[chunkId=" + chunkId
                + ", file=" + file
                + ", section=" + section
                + ", lines=" + lines()
                + ", vectorSimilarity=" + vectorSimilarity
                + ']';
    }
}
