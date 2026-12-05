package com.ilyalivingstone.aiadvent.day25.retrieval;

import org.junit.jupiter.api.Test;

import java.util.List;

import static org.junit.jupiter.api.Assertions.assertEquals;

/** Offline-проверки contextSimilarity = max(vector_similarity) (контракт §6.2). */
class ContextSimilarityTest {

    @Test
    void emptyContextHasZeroSimilarity() {
        assertEquals(0.0, ContextSimilarity.of(List.of()));
        assertEquals(0.0, ContextSimilarity.of(null));
    }

    @Test
    void similarityIsMaximumAndRoundedToSixDigits() {
        assertEquals(0.7, ContextSimilarity.of(List.of(hit(0.2), hit(0.7), hit(0.35))));
        assertEquals(0.123457, ContextSimilarity.of(List.of(hit(0.123456789))));
        assertEquals(-0.2, ContextSimilarity.of(List.of(hit(-0.55), hit(-0.2))));
    }

    @Test
    void weakContextIsRecognisedByHostThresholdComparison() {
        // Java не решает weakContext, но значение должно быть пригодно для guard §6.2.
        double weak = ContextSimilarity.of(List.of(hit(0.1), hit(0.2)));
        assertEquals(0.2, weak);
        assertEquals(true, weak < 0.40, "0.2 < abstainThreshold=0.40 — слабый контекст");

        double strong = ContextSimilarity.of(List.of(hit(0.61), hit(0.2)));
        assertEquals(false, strong < 0.40, "0.61 >= 0.40 — контекст достаточный");
    }

    private static RetrievalHit hit(double similarity) {
        return new RetrievalHit("0000000000000001", "docs/fixture.md", "Fixture",
                "synthetic text", 1, 1, similarity, similarity);
    }
}
