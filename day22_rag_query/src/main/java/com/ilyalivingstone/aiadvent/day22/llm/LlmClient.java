package com.ilyalivingstone.aiadvent.day22.llm;

/**
 * Minimal chat-completion client used by both RAG and NO_RAG modes. The
 * implementation only sends already-assembled prompts; prompt construction is
 * {@link PromptBuilder}'s job.
 */
public interface LlmClient extends AutoCloseable {

    LlmResponse complete(LlmRequest request) throws LlmException;

    /** Human-readable client/model name for evidence, e.g. {@code deepseek-chat}. */
    String name();

    @Override
    default void close() {
        // Most clients own no resources; network clients override this.
    }
}
