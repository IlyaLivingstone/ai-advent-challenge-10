package com.ilyalivingstone.aiadvent.day23.eval;

import com.ilyalivingstone.aiadvent.day23.retrieval.RetrievalHit;
import com.ilyalivingstone.aiadvent.day23.retrieval.RetrievalParams;
import com.ilyalivingstone.aiadvent.day23.retrieval.Variant;

import java.util.List;
import java.util.Objects;

/**
 * Результат одного элемента матрицы {@code (questionId, variant, index)}.
 *
 * <p>Ошибка элемента не роняет batch: {@link #errorCode()} не {@code null},
 * {@link #metrics()} {@code null}, выдача пустая, элемент исключается из
 * знаменателя агрегата.</p>
 */
public record ItemResult(
        String questionId,
        String index,
        Variant variant,
        String errorCode,
        boolean rewritten,
        String queryHash,
        RetrievalParams params,
        List<RetrievalHit> returned,
        RetrievalMetrics.ItemMetrics metrics,
        int filteredOut,
        long durationMs) {

    public ItemResult {
        Objects.requireNonNull(questionId, "questionId");
        Objects.requireNonNull(index, "index");
        Objects.requireNonNull(variant, "variant");
        Objects.requireNonNull(params, "params");
        returned = List.copyOf(Objects.requireNonNull(returned, "returned"));
        if (errorCode != null && metrics != null) {
            throw new IllegalArgumentException("ошибка элемента не должна иметь метрик");
        }
        if (errorCode == null && metrics == null) {
            throw new IllegalArgumentException("успешный элемент обязан иметь метрики");
        }
        if (filteredOut < 0) {
            throw new IllegalArgumentException("filteredOut не может быть отрицательным");
        }
    }

    public boolean ok() {
        return errorCode == null;
    }

    /** Элемент-ошибка без метрик и без выдачи. */
    public static ItemResult error(String questionId, String index, Variant variant,
                                   String errorCode, boolean rewritten, String queryHash,
                                   RetrievalParams params, long durationMs) {
        return new ItemResult(questionId, index, variant, errorCode, rewritten, queryHash,
                params, List.of(), null, 0, durationMs);
    }
}
