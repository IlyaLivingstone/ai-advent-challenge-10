package com.ilyalivingstone.aiadvent.day28.retrieval;

/** Публичные метаданные открытого индекса (без пути и текста). */
public record IndexInfo(
        String id,
        String strategy,
        int chunks,
        String embedder,
        int dim,
        String normalize) {
}
