package com.ilyalivingstone.aiadvent.day24.citation;

import com.ilyalivingstone.aiadvent.day24.retrieval.RetrievalHit;
import org.junit.jupiter.api.Test;

import java.util.List;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

/** Offline-проверки weak-context evidence (контракт §4.3, §8.1). */
class ContextEvidenceTest {

    @Test
    void emptyContextHasZeroSimilarityAndEmptyEvidence() {
        ContextEvidence empty = ContextEvidence.of(List.of(), 0.4);
        assertEquals(0.0, empty.contextSimilarity());
        assertEquals(0, empty.chunkCount());
        assertEquals(ContextEvidence.EMPTY, empty.abstainEvidence());
        assertTrue(empty.isEmpty());
        assertTrue(empty.requiresAbstain());
    }

    @Test
    void contextSimilarityIsMaxAndThresholdIsStrict() {
        ContextEvidence strong = ContextEvidence.of(List.of(hit(0.2), hit(0.7)), 0.4);
        assertEquals(0.7, strong.contextSimilarity());
        assertEquals(ContextEvidence.STRONG, strong.abstainEvidence());
        assertFalse(strong.requiresAbstain());

        ContextEvidence boundary = ContextEvidence.of(List.of(hit(0.4)), 0.4);
        assertEquals(ContextEvidence.STRONG, boundary.abstainEvidence(),
                "порог сравнивается строго: 0.4 < 0.4 — false");

        ContextEvidence weak = ContextEvidence.of(List.of(hit(0.399999)), 0.4);
        assertEquals(ContextEvidence.WEAK, weak.abstainEvidence());
        assertTrue(weak.requiresAbstain());

        ContextEvidence negative = ContextEvidence.of(List.of(hit(-0.2)), 0.0);
        assertEquals(ContextEvidence.WEAK, negative.abstainEvidence());
        assertTrue(negative.requiresAbstain());
    }

    @Test
    void thresholdOutsideUnitIntervalIsRejected() {
        assertThrows(IllegalArgumentException.class, () -> ContextEvidence.of(List.of(), -0.01));
        assertThrows(IllegalArgumentException.class, () -> ContextEvidence.of(List.of(), 1.01));
    }

    private static RetrievalHit hit(double similarity) {
        return new RetrievalHit("0000000000000001", "docs/fixture.md", "Fixture",
                "synthetic text", 1, 1, similarity, similarity);
    }
}
