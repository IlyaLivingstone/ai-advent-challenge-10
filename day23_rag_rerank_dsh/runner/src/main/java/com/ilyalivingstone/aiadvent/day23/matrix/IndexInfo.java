package com.ilyalivingstone.aiadvent.day23.matrix;

import com.ilyalivingstone.aiadvent.day23.retrieval.IndexRetriever;

/** Публичные метаданные открытого индекса (без пути и текста). */
public record IndexInfo(
        String id,
        String strategy,
        int chunks,
        String embedder,
        int dim,
        String normalize) {

    public static IndexInfo of(IndexRetriever retriever) {
        return new IndexInfo(
                retriever.indexId(),
                retriever.meta().strategy(),
                retriever.meta().chunks(),
                retriever.meta().embedder(),
                retriever.meta().dim(),
                retriever.meta().normalize());
    }
}
