package com.ilyalivingstone.aiadvent.day22.retrieval;

import java.util.Objects;

/**
 * Один чанк, найденный гибридным retrieval.
 *
 * <p>Это единственный контракт между retrieval и LLM-слоем Day 22. Поля
 * {@code bm25Rank/bm25Score/vectorRank/vectorScore} равны {@code null}, если
 * соответствующая ветка поиска не дала этот чанк (например, при BM25-only
 * поиске нет векторных оценок).</p>
 *
 * <p>{@link #text()} — приватный текст чанка; он нужен prompt'у, но не должен
 * попадать в коммитируемые отчёты, логи и вывод CLI без явного
 * {@code --show-text}. Поэтому {@link #toString()} текст не печатает.</p>
 */
public record SearchHit(
        String chunkId,
        String source,
        String title,
        String file,
        String section,
        int startLine,
        int endLine,
        String text,
        boolean synthetic,
        Integer bm25Rank,
        Double bm25Score,
        Integer vectorRank,
        Double vectorScore,
        double rrfScore) {

    public SearchHit {
        Objects.requireNonNull(chunkId, "chunkId");
        if (chunkId.isBlank()) {
            throw new IllegalArgumentException("chunkId не должен быть пустым");
        }
        Objects.requireNonNull(file, "file");
        Objects.requireNonNull(text, "text");
        if (startLine < 1 || endLine < startLine) {
            throw new IllegalArgumentException("некорректный диапазон строк " + startLine + "-" + endLine);
        }
    }

    /** Совместимое с Day 21 представление диапазона строк. */
    public String lines() {
        return startLine + "-" + endLine;
    }

    /** Безопасное представление: приватный текст в него не входит. */
    @Override
    public String toString() {
        return "SearchHit[chunkId=" + chunkId
                + ", source=" + source
                + ", title=" + title
                + ", file=" + file
                + ", section=" + section
                + ", lines=" + lines()
                + ", synthetic=" + synthetic
                + ", bm25Rank=" + bm25Rank
                + ", bm25Score=" + bm25Score
                + ", vectorRank=" + vectorRank
                + ", vectorScore=" + vectorScore
                + ", rrfScore=" + rrfScore
                + ']';
    }
}
