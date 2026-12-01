package com.ilyalivingstone.aiadvent.day22.llm;

import java.util.List;
import java.util.Objects;

/**
 * One model answer plus machine-checkable metadata.
 *
 * @param citedNumbers {@code [n]} references found in {@code text}, in order
 *                     of first appearance and de-duplicated; range validity
 *                     against the number of supplied chunks is checked by
 *                     {@link Citations#allValid(List, int)}
 */
public record LlmResponse(
        String text,
        List<Integer> citedNumbers,
        String model,
        long latencyMs,
        Integer promptTokens,
        Integer completionTokens,
        String finishReason) {

    public LlmResponse {
        text = text == null ? "" : text;
        citedNumbers = citedNumbers == null ? List.of() : List.copyOf(citedNumbers);
        model = model == null ? "" : model;
        if (latencyMs < 0) {
            throw new IllegalArgumentException("latencyMs must not be negative");
        }
    }

    public boolean hasAnswer() {
        return !text.isBlank();
    }

    /** True when every citation points at one of {@code sources} supplied chunks. */
    public boolean citationsValid(int sources) {
        return Citations.allValid(citedNumbers, sources);
    }

    /** Answers may quote private corpus text; diagnostics show only shape. */
    @Override
    public String toString() {
        return "LlmResponse[model=" + model
                + ", chars=" + text.length()
                + ", citations=" + citedNumbers
                + ", latencyMs=" + latencyMs
                + ", promptTokens=" + promptTokens
                + ", completionTokens=" + completionTokens
                + ", finishReason=" + finishReason
                + ']';
    }
}
