package com.ilyalivingstone.aiadvent.day22.llm;

import java.util.Objects;
import java.util.regex.Pattern;

/**
 * One fully assembled LLM call. {@code systemPrompt} and {@code userPrompt}
 * are produced by {@link PromptBuilder}; the client does not add any content
 * of its own besides provider-specific JSON fields.
 *
 * @param questionId evaluation question id ({@code q01}…), or {@code null}
 *                   for the ad-hoc {@code ask} command
 * @param question   original question, kept for evidence/fake lookup
 */
public record LlmRequest(
        RagMode mode,
        String questionId,
        String question,
        String model,
        String systemPrompt,
        String userPrompt,
        double temperature,
        int maxTokens,
        String promptSha256) {

    private static final Pattern SHA256_HEX = Pattern.compile("[0-9a-f]{64}");

    public LlmRequest {
        Objects.requireNonNull(mode, "mode");
        questionId = questionId == null || questionId.isBlank() ? null : questionId;
        requireNonBlank(question, "question");
        requireNonBlank(model, "model");
        requireNonBlank(systemPrompt, "systemPrompt");
        requireNonBlank(userPrompt, "userPrompt");
        if (!Double.isFinite(temperature) || temperature < 0.0 || temperature > 2.0) {
            throw new IllegalArgumentException("temperature must be within 0..2");
        }
        if (maxTokens <= 0) {
            throw new IllegalArgumentException("maxTokens must be positive");
        }
        if (promptSha256 == null || !SHA256_HEX.matcher(promptSha256).matches()) {
            throw new IllegalArgumentException("promptSha256 must be 64 lowercase hex characters");
        }
    }

    private static void requireNonBlank(String value, String field) {
        if (value == null || value.isBlank()) {
            throw new IllegalArgumentException(field + " must not be blank");
        }
    }

    /** Prompts/questions may contain private text, so they are omitted from diagnostics. */
    @Override
    public String toString() {
        return "LlmRequest[mode=" + mode.cliValue()
                + ", questionId=" + questionId
                + ", model=" + model
                + ", temperature=" + temperature
                + ", maxTokens=" + maxTokens
                + ", promptSha256=" + promptSha256
                + ']';
    }
}
