package com.ilyalivingstone.aiadvent.day23.matrix;

import com.ilyalivingstone.aiadvent.day23.retrieval.RetrievalParams;
import com.ilyalivingstone.aiadvent.day23.retrieval.Variant;

import java.util.List;
import java.util.Map;

/** Разобранный и провалидированный {@code POST /batch}. */
public record BatchRequest(
        List<BatchQuestion> questions,
        List<String> indexes,
        List<Variant> variants,
        RetrievalParams params,
        Map<String, String> rewrittenQueries) {

    public BatchRequest {
        questions = List.copyOf(questions);
        indexes = List.copyOf(indexes);
        variants = List.copyOf(variants);
        rewrittenQueries = Map.copyOf(rewrittenQueries);
    }
}
