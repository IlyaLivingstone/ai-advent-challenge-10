package com.ilyalivingstone.aiadvent.day22.llm;

import com.ilyalivingstone.aiadvent.day22.retrieval.RetrievalException;
import com.ilyalivingstone.aiadvent.day22.retrieval.Retriever;
import com.ilyalivingstone.aiadvent.day22.retrieval.SearchHit;

import java.util.List;
import java.util.Objects;

/**
 * Orchestrates one question in one mode: optional retrieval, deterministic
 * prompt assembly and a single LLM call. NO_RAG deliberately does not touch
 * the retriever; RAG retrieves first and passes the same question to the
 * model. A {@code null} retriever is allowed for NO_RAG only, so an offline
 * no-RAG run needs neither an index nor an embedding model.
 */
public final class AskService {

    public static final int MIN_TOP_K = 1;
    public static final int MAX_TOP_K = 20;
    public static final String NO_INDEX_ID = "none";

    private final Retriever retriever;
    private final LlmClient llm;
    private final LlmSettings settings;

    /** Creates a service that can answer RAG questions from {@code retriever}. */
    public AskService(Retriever retriever, LlmClient llm, LlmSettings settings) {
        this.llm = Objects.requireNonNull(llm, "llm");
        this.settings = Objects.requireNonNull(settings, "settings");
        this.retriever = retriever;
    }

    public AskResult ask(String question, String questionId, RagMode mode, int topK)
            throws LlmException, RetrievalException {
        if (question == null || question.isBlank()) {
            throw new IllegalArgumentException("question must not be blank");
        }
        if (topK < MIN_TOP_K || topK > MAX_TOP_K) {
            throw new IllegalArgumentException("topK must be within " + MIN_TOP_K + ".." + MAX_TOP_K);
        }
        List<SearchHit> hits = List.of();
        long retrievalMs = 0L;
        if (mode == RagMode.RAG) {
            if (retriever == null) {
                throw new IllegalStateException("RAG mode requires a retriever");
            }
            long started = System.nanoTime();
            List<SearchHit> retrieved = retriever.retrieve(question, topK);
            retrievalMs = (System.nanoTime() - started) / 1_000_000L;
            hits = retrieved == null ? List.of() : List.copyOf(retrieved);
        }
        Prompt prompt = PromptBuilder.build(mode, question, hits, settings.contextChars());
        LlmRequest request = new LlmRequest(mode, questionId, question, settings.model(),
                prompt.system(), prompt.user(), settings.temperature(), settings.maxTokens(), prompt.sha256());
        LlmResponse response = llm.complete(request);
        String indexId = retriever == null ? NO_INDEX_ID : retriever.indexId();
        return new AskResult(questionId, question, mode, indexId, topK,
                prompt, hits, response, settings.model(), retrievalMs, llm.name());
    }
}
