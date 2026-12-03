package com.ilyalivingstone.aiadvent.day23.matrix;

import com.ilyalivingstone.aiadvent.day23.eval.Aggregate;
import com.ilyalivingstone.aiadvent.day23.eval.ItemResult;
import com.ilyalivingstone.aiadvent.day23.retrieval.RetrievalParams;

import java.time.Instant;
import java.util.List;

/** Результат матричного batch: элементы и агрегаты {@code variant × index}. */
public record BatchResult(
        Instant generatedAt,
        RetrievalParams params,
        List<IndexInfo> indexes,
        List<ItemResult> items,
        List<Aggregate> aggregates) {

    public BatchResult {
        indexes = List.copyOf(indexes);
        items = List.copyOf(items);
        aggregates = List.copyOf(aggregates);
    }
}
