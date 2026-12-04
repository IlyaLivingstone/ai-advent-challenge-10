package com.ilyalivingstone.aiadvent.day24.retrieval;

import java.util.Objects;

/**
 * Точный текст и метаданные чанка, прочитанные из Lucene stored-полей.
 *
 * <p>Текст — приватный и сериализуется только в {@code POST /context}; literal
 * verification structured answer выполняется Host'ом. В {@link #toString()}
 * текста нет.</p>
 */
public record ChunkView(
        String chunkId,
        String file,
        String section,
        String text,
        int startLine,
        int endLine) {

    public ChunkView {
        Objects.requireNonNull(chunkId, "chunkId");
        Objects.requireNonNull(file, "file");
        Objects.requireNonNull(text, "text");
        if (startLine < 1 || endLine < startLine) {
            throw new IllegalArgumentException("некорректный диапазон строк "
                    + startLine + "-" + endLine + " у чанка " + chunkId);
        }
    }

    public String lines() {
        return startLine + "-" + endLine;
    }

    /** Безопасное представление без текста чанка. */
    @Override
    public String toString() {
        return "ChunkView[chunkId=" + chunkId
                + ", file=" + file
                + ", section=" + section
                + ", lines=" + lines()
                + ", chars=" + text.length()
                + ']';
    }
}
