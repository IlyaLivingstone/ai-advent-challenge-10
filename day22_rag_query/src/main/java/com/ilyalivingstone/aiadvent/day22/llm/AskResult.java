package com.ilyalivingstone.aiadvent.day22.llm;

import com.ilyalivingstone.aiadvent.day22.retrieval.SearchHit;

import java.util.List;

/**
 * Result of one {@code ask} invocation. Contains the exact prompt, retrieval
 * hits and model response needed for local (git-ignored) evidence.
 */
public record AskResult(
        String questionId,
        String question,
        RagMode mode,
        String indexId,
        int topK,
        Prompt prompt,
        List<SearchHit> hits,
        LlmResponse response,
        String model,
        long retrievalMs,
        String llmName) {

    public AskResult {
        hits = hits == null ? List.of() : List.copyOf(hits);
        if (retrievalMs < 0) {
            throw new IllegalArgumentException("retrievalMs must not be negative");
        }
    }

    /** Prompt/question/answer may contain private text; diagnostics show only shape. */
    @Override
    public String toString() {
        return "AskResult[questionId=" + questionId
                + ", mode=" + (mode == null ? null : mode.cliValue())
                + ", index=" + indexId
                + ", topK=" + topK
                + ", hits=" + hits.size()
                + ", model=" + model
                + ", retrievalMs=" + retrievalMs
                + ", response=" + response
                + ']';
    }
}
