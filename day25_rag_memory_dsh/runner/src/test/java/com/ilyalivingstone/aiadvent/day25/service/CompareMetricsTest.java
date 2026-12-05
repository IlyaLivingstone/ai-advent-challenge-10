package com.ilyalivingstone.aiadvent.day25.service;

import com.ilyalivingstone.aiadvent.day25.retrieval.RetrievalHit;
import org.junit.jupiter.api.Test;

import java.util.List;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

/** Offline-проверки gold-метрик raw/restored (контракт §9.1). */
class CompareMetricsTest {

    private static final String A = "aaaaaaaaaaaaaaaa";
    private static final String B = "bbbbbbbbbbbbbbbb";
    private static final String C = "cccccccccccccccc";
    private static final String Z = "9999999999999999";

    @Test
    void rawMissRestoredHit() {
        CompareSide miss = CompareMetrics.evaluate(List.of(hit(C, 0.9), hit(B, 0.8)), 3,
                List.of(A), List.of(A));
        assertEquals(List.of(0), miss.requiredRanks());
        assertEquals(0, miss.firstRequiredRank());
        assertFalse(miss.hitAtTopK());
        assertFalse(miss.coverageAtTopK());
        assertEquals(0.0, miss.mrr());
        assertEquals(2, miss.noiseCount());
        assertEquals(1.0, miss.noiseRatio());

        CompareSide hit = CompareMetrics.evaluate(List.of(hit(A, 0.8), hit(C, 0.7)), 3,
                List.of(A), List.of(A, C));
        assertEquals(List.of(1), hit.requiredRanks());
        assertEquals(1, hit.firstRequiredRank());
        assertTrue(hit.hitAtTopK());
        assertTrue(hit.coverageAtTopK());
        assertEquals(1.0, hit.mrr());
        assertEquals(0, hit.noiseCount());
        assertEquals(0.0, hit.noiseRatio());
    }

    @Test
    void coverageRequiresEveryRequiredChunkInTopKAndMrrUsesBestRank() {
        CompareSide side = CompareMetrics.evaluate(
                List.of(hit(C, 0.9), hit(B, 0.8), hit(A, 0.7)), 3, List.of(A, B), List.of(A, B));
        assertEquals(List.of(3, 2), side.requiredRanks());
        assertEquals(2, side.firstRequiredRank(), "MRR — по лучшему (минимальному) рангу required");
        assertTrue(side.hitAtTopK());
        assertTrue(side.coverageAtTopK());
        assertEquals(0.5, side.mrr());

        CompareSide partial = CompareMetrics.evaluate(
                List.of(hit(A, 0.9), hit(C, 0.8)), 2, List.of(A, B), List.of(A, B));
        assertTrue(partial.hitAtTopK());
        assertFalse(partial.coverageAtTopK(), "B отсутствует — coverage=false");
    }

    @Test
    void rankBeyondTopKIsNotAHit() {
        CompareSide side = CompareMetrics.evaluate(
                List.of(hit(C, 0.9), hit(B, 0.8), hit(A, 0.7)), 2, List.of(A), List.of(A));
        assertEquals(List.of(3), side.requiredRanks());
        assertEquals(3, side.firstRequiredRank());
        assertFalse(side.hitAtTopK());
        assertFalse(side.coverageAtTopK());
        assertEquals(0.333333, side.mrr());
    }

    @Test
    void emptyRequiredYieldsNullMetricsAndNoiseByGold() {
        CompareSide side = CompareMetrics.evaluate(
                List.of(hit(A, 0.9), hit(C, 0.8)), 2, List.of(), List.of(A));
        assertTrue(side.requiredRanks().isEmpty());
        assertNull(side.firstRequiredRank());
        assertNull(side.hitAtTopK());
        assertNull(side.coverageAtTopK());
        assertNull(side.mrr());
        assertEquals(1, side.noiseCount(), "C вне gold, A — gold");
        assertEquals(0.5, side.noiseRatio());
    }

    @Test
    void duplicateIdsAreDeduplicatedWithoutChangingOrder() {
        CompareSide side = CompareMetrics.evaluate(
                List.of(hit(A, 0.9), hit(A, 0.8), hit(B, 0.7), hit(C, 0.6)),
                4,
                List.of(A, A, B),
                List.of(A, B, B));
        assertEquals(3, side.hits().size(), "выдача дедуплицируется по chunk_id");
        assertEquals(List.of(A, B, C),
                side.hits().stream().map(RetrievalHit::chunkId).toList());
        assertEquals(List.of(1, 2), side.requiredRanks(), "required дедуплицируется");
        assertEquals(1, side.firstRequiredRank());
        assertTrue(side.hitAtTopK());
        assertTrue(side.coverageAtTopK());
        assertEquals(1, side.noiseCount());
        assertEquals(0.333333, side.noiseRatio());
    }

    @Test
    void noHitAnywhere() {
        CompareSide side = CompareMetrics.evaluate(List.of(hit(B, 0.4), hit(C, 0.3)), 2,
                List.of(Z), List.of(Z));
        assertEquals(List.of(0), side.requiredRanks());
        assertEquals(0, side.firstRequiredRank());
        assertFalse(side.hitAtTopK());
        assertFalse(side.coverageAtTopK());
        assertEquals(0.0, side.mrr());
        assertEquals(2, side.noiseCount());
        assertEquals(1.0, side.noiseRatio());
    }

    @Test
    void emptyHitsProduceZeroNoiseRatio() {
        CompareSide side = CompareMetrics.evaluate(List.of(), 5, List.of(A), List.of(A));
        assertTrue(side.hits().isEmpty());
        assertEquals(0, side.noiseCount());
        assertEquals(0.0, side.noiseRatio());
        assertFalse(side.hitAtTopK());
    }

    private static RetrievalHit hit(String chunkId, double similarity) {
        return new RetrievalHit(chunkId, "docs/" + chunkId + ".md", "Section",
                "synthetic text", 1, 1, similarity, similarity);
    }
}
