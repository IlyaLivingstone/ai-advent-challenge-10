package com.ilyalivingstone.aiadvent.day23.retrieval;

import java.util.List;

/**
 * Результат вариантного пайплайна: финальная выдача и число чанков,
 * отброшенных фильтром V2 (для остальных вариантов — 0).
 */
public record VariantRun(List<RetrievalHit> hits, int filteredOut) {

    public VariantRun {
        hits = List.copyOf(hits);
        if (filteredOut < 0) {
            throw new IllegalArgumentException("filteredOut не может быть отрицательным");
        }
    }
}
