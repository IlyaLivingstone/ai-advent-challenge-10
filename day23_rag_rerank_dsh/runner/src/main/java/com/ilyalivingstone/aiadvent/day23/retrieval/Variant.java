package com.ilyalivingstone.aiadvent.day23.retrieval;

import java.util.List;
import java.util.Locale;

/**
 * Четыре варианта retrieval Day 23 (контракт, раздел 4.3).
 *
 * <p>Канонический порядок объявления — порядок в контракте и в API:
 * {@code vector}, {@code vector-filter-rerank}, {@code hybrid-bm25},
 * {@code vector-rewrite}. Имена вариантов — единственный внешний
 * идентификатор: enum не сериализуется в JSON.</p>
 */
public enum Variant {

    /** V1: kNN-only, только усечение до postTopK. */
    VECTOR("vector"),

    /** V2: kNN, фильтр по cosine threshold и детерминированный heuristic rerank. */
    VECTOR_FILTER_RERANK("vector-filter-rerank"),

    /** V3: BM25 + kNN, слияние RRF (k=60), без threshold и rerank. */
    HYBRID_BM25("hybrid-bm25"),

    /** V4: тот же kNN-only пайплайн, но по переданному переформулированному запросу. */
    VECTOR_REWRITE("vector-rewrite");

    private final String id;

    Variant(String id) {
        this.id = id;
    }

    /** Имя варианта в JSON/API. */
    public String id() {
        return id;
    }

    /** Канонический порядок всех вариантов. */
    public static List<Variant> canonical() {
        return List.of(values());
    }

    /** Разбор имени варианта; {@code null} для неизвестного имени. */
    public static Variant fromId(String id) {
        if (id == null) {
            return null;
        }
        String normalized = id.trim().toLowerCase(Locale.ROOT);
        for (Variant variant : values()) {
            if (variant.id.equals(normalized)) {
                return variant;
            }
        }
        return null;
    }

    /** Требует ли вариант переданного rewritten query. */
    public boolean needsRewrittenQuery() {
        return this == VECTOR_REWRITE;
    }

    @Override
    public String toString() {
        return id;
    }
}
