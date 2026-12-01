package com.ilyalivingstone.aiadvent.day22.eval;

import org.junit.jupiter.api.Test;

import java.nio.file.Path;
import java.util.List;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

class RetrievalMetricsTest {

    @Test
    void computesHitCoverageAndMrrForOneChunk() {
        RetrievalMetrics.QuestionResult result = RetrievalMetrics.evaluate(
                "q01", List.of("a", "b", "c", "d", "e"), List.of("c"));
        assertEquals(List.of(3), result.requiredRanks());
        assertFalse(result.hitAt1());
        assertTrue(result.hitAt3());
        assertTrue(result.hitAt5());
        assertFalse(result.coverageAt1());
        assertTrue(result.coverageAt3());
        assertEquals(3, result.firstRequiredRank());
    }

    @Test
    void missingRequiredChunkGivesZeroRankAndNoCoverage() {
        RetrievalMetrics.QuestionResult result = RetrievalMetrics.evaluate(
                "q06", List.of("a", "b", "c", "d", "e"), List.of("x"));
        assertEquals(List.of(0), result.requiredRanks());
        assertFalse(result.hitAt5());
        assertFalse(result.coverageAt5());
        assertEquals(0, result.firstRequiredRank());
    }

    @Test
    void coverageRequiresAllRequiredChunks() {
        RetrievalMetrics.QuestionResult partial = RetrievalMetrics.evaluate(
                "q08", List.of("a", "b", "c", "d", "e"), List.of("b", "z"));
        assertEquals(List.of(2, 0), partial.requiredRanks());
        assertTrue(partial.hitAt5());
        assertFalse(partial.coverageAt5());
        assertEquals(2, partial.firstRequiredRank());

        RetrievalMetrics.QuestionResult full = RetrievalMetrics.evaluate(
                "q08", List.of("a", "b", "c", "d", "e"), List.of("b", "d"));
        assertTrue(full.coverageAt5());
        assertEquals(2, full.firstRequiredRank());
    }

    @Test
    void aggregateUsesFractionsAndMrr() {
        List<RetrievalMetrics.QuestionResult> results = List.of(
                RetrievalMetrics.evaluate("q1", List.of("a", "b"), List.of("a")),
                RetrievalMetrics.evaluate("q2", List.of("a", "b"), List.of("b")),
                RetrievalMetrics.evaluate("q3", List.of("a", "b"), List.of("z")));
        RetrievalMetrics.Aggregate aggregate = RetrievalMetrics.aggregate(results);
        assertEquals(3, aggregate.questions());
        assertEquals("1/3", aggregate.hitAt1Text());
        assertEquals("2/3", aggregate.hitAt5Text());
        assertEquals("1/3", aggregate.coverageAt1Text());
        assertEquals(0.5, aggregate.mrr(), 1e-9);
        assertEquals("0.500", aggregate.mrrText());
    }

    @Test
    void emptyRequiredIsRejected() {
        assertThrows(IllegalArgumentException.class,
                () -> RetrievalMetrics.evaluate("q1", List.of("a"), List.of()));
    }

    @Test
    void liveQuestionSetHasTenQuestionsAndS1Gold() throws Exception {
        QuestionSet set = QuestionSet.load(Path.of("questions.json"));
        assertEquals(10, set.size());
        assertEquals("s1", set.defaultIndex());
        set.requireGoldFor("s1");
        set.requireGoldFor("s2");
        Question q06 = set.question("q06");
        assertEquals(List.of("55908077f9019232"), q06.goldFor("s1").requiredChunkIds());
        assertTrue(q06.requiredFacts().size() >= 4);
        assertThrows(IllegalArgumentException.class, () -> set.question("q06").goldFor("missing"));

        Question q07 = set.question("q07");
        assertEquals(List.of("d061ec4d851d012b", "4c904a1ec4c957a8"),
                q07.goldFor("s1").requiredChunkIds());
        assertEquals(q07.goldFor("s1").chunkIds(), q07.goldFor("s1").requiredChunkIds());
    }

    @Test
    void q07TwoRequiredChunksChangeCoverageAt1ButNotMrr() {
        RetrievalMetrics.QuestionResult oldGold = RetrievalMetrics.evaluate(
                "q07", List.of("d061ec4d851d012b", "x", "4c904a1ec4c957a8", "y", "z"),
                List.of("d061ec4d851d012b"));
        assertTrue(oldGold.coverageAt1());
        assertEquals(1, oldGold.firstRequiredRank());

        RetrievalMetrics.QuestionResult fixedGold = RetrievalMetrics.evaluate(
                "q07", List.of("d061ec4d851d012b", "x", "4c904a1ec4c957a8", "y", "z"),
                List.of("d061ec4d851d012b", "4c904a1ec4c957a8"));
        assertEquals(List.of(1, 3), fixedGold.requiredRanks());
        assertTrue(fixedGold.hitAt1());
        assertFalse(fixedGold.coverageAt1());
        assertTrue(fixedGold.coverageAt3());
        assertTrue(fixedGold.coverageAt5());
        assertEquals(1, fixedGold.firstRequiredRank());
    }
}
