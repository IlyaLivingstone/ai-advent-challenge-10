package com.ilyalivingstone.aiadvent.day23.eval;

import com.ilyalivingstone.aiadvent.day23.retrieval.RetrievalHit;
import com.ilyalivingstone.aiadvent.day23.retrieval.RetrievalParams;
import com.ilyalivingstone.aiadvent.day23.retrieval.Variant;
import org.junit.jupiter.api.Test;

import java.util.List;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

class RetrievalMetricsTest {

    private static final RetrievalParams PARAMS = RetrievalParams.defaults();

    @Test
    void computesRanksHitCoverageNoiseAndMrr() {
        RetrievalMetrics.ItemMetrics metrics = RetrievalMetrics.evaluate(
                List.of("a", "b", "c", "d", "e"),
                List.of("b", "d"),
                List.of("b", "d", "gold-extra"),
                5);

        assertEquals(List.of(2, 4), metrics.requiredRanks());
        assertEquals(2, metrics.firstRequiredRank());
        assertFalse(metrics.hitAt1());
        assertTrue(metrics.hitAt3());
        assertTrue(metrics.hitAt5());
        assertTrue(metrics.hitAtPostTopK());
        assertFalse(metrics.coverageAt1());
        assertFalse(metrics.coverageAt3());
        assertTrue(metrics.coverageAt5());
        assertEquals(3, metrics.noiseCount(), "a/c/e не входят в полный gold");
        assertEquals(0.6, metrics.noiseRatio(), 1e-12);
        assertEquals(0.5, metrics.mrrContribution(), 1e-12);
    }

    @Test
    void goldButNotRequiredChunkIsNotNoise() {
        RetrievalMetrics.ItemMetrics metrics = RetrievalMetrics.evaluate(
                List.of("required", "gold-extra", "stranger"),
                List.of("required"),
                List.of("required", "gold-extra"),
                5);
        assertEquals(1, metrics.noiseCount());
        assertEquals(1.0 / 3.0, metrics.noiseRatio(), 1e-12);
        assertTrue(metrics.coverageAt1());
        assertEquals(1, metrics.firstRequiredRank());
    }

    @Test
    void missingRequiredGivesZeroRankAndNoHit() {
        RetrievalMetrics.ItemMetrics metrics = RetrievalMetrics.evaluate(
                List.of("a", "b"), List.of("required"), List.of("required"), 5);
        assertEquals(List.of(0), metrics.requiredRanks());
        assertEquals(0, metrics.firstRequiredRank());
        assertFalse(metrics.hitAtPostTopK());
        assertFalse(metrics.coverageAtPostTopK());
        assertEquals(0.0, metrics.mrrContribution());
        assertEquals(2, metrics.noiseCount());
        assertEquals(1.0, metrics.noiseRatio(), 1e-12);
    }

    @Test
    void emptyReturnedHasZeroNoiseRatioAndNoMetrics() {
        RetrievalMetrics.ItemMetrics metrics = RetrievalMetrics.evaluate(
                List.of(), List.of("required"), List.of("required"), 3);
        assertEquals(0, metrics.noiseCount());
        assertEquals(0.0, metrics.noiseRatio());
        assertEquals(0.0, metrics.mrrContribution());
        assertEquals(List.of(), metrics.returnedIds());
    }

    @Test
    void postTopKControlsHitAndCoverageAtPostTopK() {
        RetrievalMetrics.ItemMetrics metrics = RetrievalMetrics.evaluate(
                List.of("a", "required", "b", "c", "d"),
                List.of("required"), List.of("required"), 2);
        assertTrue(metrics.hitAtPostTopK());
        assertTrue(metrics.coverageAtPostTopK());
        assertEquals(2, metrics.firstRequiredRank());
    }

    @Test
    void emptyRequiredIsRejected() {
        assertThrows(IllegalArgumentException.class,
                () -> RetrievalMetrics.evaluate(List.of("a"), List.of(), List.of("a"), 5));
    }

    @Test
    void aggregateCountsOnlyEvaluatedAndKeepsMrrSum() {
        List<ItemResult> items = List.of(
                item("q1", 1.0, 2, 2, null),
                item("q2", 0.5, 1, 1, null),
                ItemResult.error("q3", "fixture", Variant.VECTOR,
                        "rewrite_missing", false, null, PARAMS, 7));
        Aggregate aggregate = Aggregate.of(Variant.VECTOR, "fixture", "structured", 3, items);
        assertEquals(3, aggregate.planned());
        assertEquals(2, aggregate.evaluated());
        assertEquals(1, aggregate.errors());
        assertEquals(2, aggregate.hitAtPostTopK());
        assertEquals(2, aggregate.coverageAtPostTopK());
        assertEquals(1.5, aggregate.mrrSum(), 1e-12);
        assertEquals(0.75, aggregate.mrr(), 1e-12);
        assertEquals(3, aggregate.noiseCountTotal());
        assertEquals(3.0, aggregate.returnedMean(), 1e-12);
        assertEquals(1.5, aggregate.filteredOutMean(), 1e-12);
    }

    @Test
    void aggregateWithNoEvaluatedHasZeroMeans() {
        List<ItemResult> items = List.of(
                ItemResult.error("q1", "fixture", Variant.VECTOR_REWRITE,
                        "rewrite_missing", true, null, PARAMS, 1));
        Aggregate aggregate = Aggregate.of(Variant.VECTOR_REWRITE, "fixture", "fixed", 1, items);
        assertEquals(0, aggregate.evaluated());
        assertEquals(1, aggregate.errors());
        assertEquals(0.0, aggregate.mrr());
        assertEquals(0.0, aggregate.noiseRatioMean());
        assertEquals(0.0, aggregate.returnedMean());
        assertEquals(0.0, aggregate.filteredOutMean());
    }

    @Test
    void mergeRecomputesMeansFromTotals() {
        Aggregate first = Aggregate.of(Variant.VECTOR, "fixture", "structured", 1,
                List.of(item("q1", 1.0, 1, 0, null)));
        Aggregate second = Aggregate.of(Variant.VECTOR, "fixture", "structured", 2,
                List.of(item("q2", 0.5, 2, 2, null),
                        item("q3", 0.0, 3, 0, null)));
        Aggregate merged = Aggregate.merge(List.of(first, second));
        assertEquals(3, merged.planned());
        assertEquals(3, merged.evaluated());
        assertEquals(0, merged.errors());
        assertEquals(1.5, merged.mrrSum(), 1e-12);
        assertEquals(0.5, merged.mrr(), 1e-12);
        assertEquals(3, merged.hitAt1());
        assertEquals(3, merged.hitAtPostTopK());
        assertEquals(9, merged.returnedTotal());
        assertEquals(3.0, merged.returnedMean(), 1e-12);
        assertEquals(2, merged.filteredOutTotal());
        assertEquals(0.666667, merged.filteredOutMean(), 1e-6);
    }

    private static ItemResult item(String id, double mrr, int noise, int filtered, String error) {
        int size = 3;
        List<RetrievalHit> hits = new java.util.ArrayList<>();
        for (int i = 0; i < size; i++) {
            hits.add(hit("c" + id + i));
        }
        RetrievalMetrics.ItemMetrics metrics = new RetrievalMetrics.ItemMetrics(
                List.of("c" + id + "0", "c" + id + "1", "c" + id + "2"),
                List.of(1), 1, true, true, true, true, true, true, true, true,
                noise, noise / (double) size, mrr);
        return new ItemResult(id, "fixture", Variant.VECTOR, error, false, "hash",
                PARAMS, hits, metrics, filtered, 3);
    }

    private static RetrievalHit hit(String id) {
        return new RetrievalHit(id, "docs/fixture.md", "section", "title", "private text",
                1, 2, 0.5, 0.0, null, null, null, null, null, true);
    }
}
