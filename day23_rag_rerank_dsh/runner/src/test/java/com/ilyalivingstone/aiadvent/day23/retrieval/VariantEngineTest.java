package com.ilyalivingstone.aiadvent.day23.retrieval;

import com.ilyalivingstone.aiadvent.day23.testutil.SyntheticIndexFixture;
import com.ilyalivingstone.aiadvent.day23.testutil.SyntheticQuestions;
import org.apache.lucene.analysis.Analyzer;
import org.apache.lucene.analysis.TokenStream;
import org.apache.lucene.analysis.tokenattributes.CharTermAttribute;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.io.IOException;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

/** Offline-проверки четырёх вариантов Day 23 на synthetic fixture (hash-256). */
class VariantEngineTest {

    @TempDir
    Path tempDir;

    private SyntheticIndexFixture.Fixture fixture;

    @BeforeEach
    void setUp() throws Exception {
        fixture = SyntheticIndexFixture.create(tempDir.resolve("fixture"));
    }

    private RetrieverFactory.OpenedIndexes open() throws RetrievalException {
        return RetrieverFactory.openAll(List.of(fixture.dir()),
                RetrieverFactory.HASH_256, null, true, true);
    }

    private static RetrievalParams params(int pool, int pre, int post, Double threshold) {
        return new RetrievalParams(pool, pre, post, threshold, RetrievalParams.RRF_K);
    }

    @Test
    void vectorPipelineUsesCosineAndPostTopK() throws Exception {
        try (RetrieverFactory.OpenedIndexes opened = open()) {
            IndexRetriever retriever = opened.retrievers().get(0);
            VariantEngine engine = new VariantEngine(retriever, params(6, 5, 5, 0.35));
            VariantRun run = engine.run(Variant.VECTOR, SyntheticQuestions.S01_QUERY);

            assertEquals(5, run.hits().size(), "postTopK ограничивает выдачу");
            assertEquals(0, run.filteredOut());
            assertEquals("0000000000000002", run.hits().get(0).chunkId());
            double previous = Double.MAX_VALUE;
            for (RetrievalHit hit : run.hits()) {
                assertNotNull(hit.vectorScore());
                assertEquals(Scores.similarityFromLuceneScore(hit.vectorScore()),
                        hit.vectorSimilarity(), 1e-12);
                assertTrue(hit.vectorSimilarity() <= previous + 1e-12, "cosine по убыванию");
                previous = hit.vectorSimilarity();
                assertNull(hit.rerankScore());
                assertNull(hit.bm25Score());
                assertNull(hit.rrfScore());
                assertTrue(hit.toString().contains(hit.chunkId()));
                assertFalse(hit.toString().contains(hit.text()), "toString не печатает текст");
            }
        }
    }

    @Test
    void preTopKOnlyLimitsFilterAndRerank() throws Exception {
        try (RetrieverFactory.OpenedIndexes opened = open()) {
            IndexRetriever retriever = opened.retrievers().get(0);
            VariantRun wide = new VariantEngine(retriever, params(6, 6, 5, null))
                    .run(Variant.VECTOR_FILTER_RERANK, SyntheticQuestions.S01_QUERY);
            VariantRun narrow = new VariantEngine(retriever, params(6, 2, 2, null))
                    .run(Variant.VECTOR_FILTER_RERANK, SyntheticQuestions.S01_QUERY);
            VariantRun one = new VariantEngine(retriever, params(6, 1, 1, null))
                    .run(Variant.VECTOR_FILTER_RERANK, SyntheticQuestions.S01_QUERY);

            assertEquals(5, wide.hits().size());
            assertTrue(narrow.hits().size() <= 2, "rerank видит ровно preTopK кандидатов");
            assertTrue(one.hits().size() <= 1);
            assertEquals(0, wide.filteredOut(), "threshold=null не фильтрует");
            assertEquals(0, narrow.filteredOut());

            VariantRun vector = new VariantEngine(retriever, params(6, 6, 5, null))
                    .run(Variant.VECTOR, SyntheticQuestions.S01_QUERY);
            assertEquals(5, vector.hits().size(), "preTopK не влияет на vector");
        }
    }

    @Test
    void thresholdFiltersAllCandidatesWithoutFallback() throws Exception {
        try (RetrieverFactory.OpenedIndexes opened = open()) {
            IndexRetriever retriever = opened.retrievers().get(0);
            VariantRun filtered = new VariantEngine(retriever, params(6, 6, 5, 1.0))
                    .run(Variant.VECTOR_FILTER_RERANK, SyntheticQuestions.S01_QUERY);
            assertTrue(filtered.hits().isEmpty(), "фильтр не делает fallback");
            assertEquals(6, filtered.filteredOut());

            VariantRun vector = new VariantEngine(retriever, params(6, 6, 5, 1.0))
                    .run(Variant.VECTOR, SyntheticQuestions.S01_QUERY);
            assertEquals(5, vector.hits().size(), "threshold не применяется к V1");
            assertEquals(0, vector.filteredOut());
            assertFalse(vector.hits().get(0).passesThreshold());
        }
    }

    @Test
    void rerankFormulaAndOrderingAreDeterministic() throws Exception {
        try (RetrieverFactory.OpenedIndexes opened = open()) {
            IndexRetriever retriever = opened.retrievers().get(0);
            String query = SyntheticQuestions.S02_QUERY;
            VariantRun run = new VariantEngine(retriever, params(6, 6, 5, null))
                    .run(Variant.VECTOR_FILTER_RERANK, query);
            assertEquals(5, run.hits().size());
            assertEquals(0, run.filteredOut());

            Set<String> queryTokens = tokens(retriever.codeAnalyzer(), query);
            double previousScore = Double.MAX_VALUE;
            double previousSimilarity = Double.MAX_VALUE;
            String previousId = "";
            for (RetrievalHit hit : run.hits()) {
                Set<String> textTokens = tokens(retriever.codeAnalyzer(), hit.text());
                Set<String> titleTokens = tokens(retriever.codeAnalyzer(),
                        (hit.title() == null ? "" : hit.title()) + " "
                                + (hit.section() == null ? "" : hit.section()));
                double termCoverage = overlap(queryTokens, textTokens) / (double) queryTokens.size();
                double titleCoverage = overlap(queryTokens, titleTokens) / (double) queryTokens.size();
                double expected = Scores.round6(0.5 * termCoverage
                        + 0.3 * Math.max(0.0, hit.vectorSimilarity())
                        + 0.2 * titleCoverage);
                assertEquals(expected, hit.rerankScore(), 1e-12,
                        "rerankScore должен считаться по формуле контракта");
                assertTrue(hit.rerankScore() <= previousScore + 1e-12, "rerankScore desc");
                if (Math.abs(hit.rerankScore() - previousScore) <= 1e-12) {
                    assertTrue(hit.vectorSimilarity() <= previousSimilarity + 1e-12,
                            "при равенстве rerankScore — similarity desc");
                    if (Math.abs(hit.vectorSimilarity() - previousSimilarity) <= 1e-12) {
                        assertTrue(hit.chunkId().compareTo(previousId) > 0,
                                "последний tie-break — chunkId asc");
                    }
                }
                previousScore = hit.rerankScore();
                previousSimilarity = hit.vectorSimilarity();
                previousId = hit.chunkId();
                assertTrue(hit.passesThreshold());
            }
        }
    }

    @Test
    void hybridUsesRrfAndIgnoresThresholdAndRerank() throws Exception {
        try (RetrieverFactory.OpenedIndexes opened = open()) {
            IndexRetriever retriever = opened.retrievers().get(0);
            VariantRun run = new VariantEngine(retriever, params(6, 5, 5, 0.99))
                    .run(Variant.HYBRID_BM25, SyntheticQuestions.S02_QUERY);

            assertFalse(run.hits().isEmpty(), "threshold не должен отбрасывать hybrid");
            assertEquals(0, run.filteredOut());
            double previousRrf = Double.MAX_VALUE;
            for (RetrievalHit hit : run.hits()) {
                assertNull(hit.rerankScore(), "hybrid не делает heuristic rerank");
                assertNotNull(hit.vectorScore());
                double expectedRrf = 0.0;
                if (hit.bm25Rank() != null) {
                    assertNotNull(hit.bm25Score());
                    expectedRrf += 1.0 / (RetrievalParams.RRF_K + hit.bm25Rank());
                }
                if (hit.vectorRank() != null) {
                    expectedRrf += 1.0 / (RetrievalParams.RRF_K + hit.vectorRank());
                }
                assertTrue(hit.bm25Rank() != null || hit.vectorRank() != null);
                assertEquals(expectedRrf, hit.rrfScore(), 1e-12);
                assertTrue(hit.rrfScore() <= previousRrf + 1e-12, "RRF desc");
                previousRrf = hit.rrfScore();
            }
        }
    }

    @Test
    void vectorRewriteUsesEffectiveQueryOnly() throws Exception {
        try (RetrieverFactory.OpenedIndexes opened = open()) {
            IndexRetriever retriever = opened.retrievers().get(0);
            String rewritten = SyntheticQuestions.rewrites().get(SyntheticQuestions.S01);
            List<String> original = ids(new VariantEngine(retriever, params(6, 5, 5, 0.35))
                    .run(Variant.VECTOR, SyntheticQuestions.S01_QUERY));
            List<String> effective = ids(new VariantEngine(retriever, params(6, 5, 5, 0.35))
                    .run(Variant.VECTOR, rewritten));
            List<String> rewriteVariant = ids(new VariantEngine(retriever, params(6, 5, 5, 0.35))
                    .run(Variant.VECTOR_REWRITE, rewritten));

            assertEquals(effective, rewriteVariant,
                    "V4 — тот же vector-пайплайн с эффективным запросом");
            assertFalse(effective.isEmpty());
            // Переформулировка не обязана менять порядок на hash-fixture, но
            // контракт требует именно kNN по эффективному запросу.
            assertEquals(original.size(), effective.size());
        }
    }

    @Test
    void candidatePoolLimitsEveryVariant() throws Exception {
        try (RetrieverFactory.OpenedIndexes opened = open()) {
            IndexRetriever retriever = opened.retrievers().get(0);
            RetrievalParams shallow = params(2, 2, 2, null);
            assertEquals(2, new VariantEngine(retriever, shallow)
                    .run(Variant.VECTOR, SyntheticQuestions.S01_QUERY).hits().size());
            assertEquals(2, new VariantEngine(retriever, shallow)
                    .run(Variant.HYBRID_BM25, SyntheticQuestions.S01_QUERY).hits().size());
            VariantRun filtered = new VariantEngine(retriever, shallow)
                    .run(Variant.VECTOR_FILTER_RERANK, SyntheticQuestions.S01_QUERY);
            assertTrue(filtered.hits().size() <= 2);
            assertTrue(filtered.filteredOut() <= 2);
        }
    }

    @Test
    void determinismForSameQueryAndParams() throws Exception {
        try (RetrieverFactory.OpenedIndexes opened = open()) {
            IndexRetriever retriever = opened.retrievers().get(0);
            RetrievalParams params = params(6, 6, 5, 0.2);
            String first = fingerprint(new VariantEngine(retriever, params)
                    .run(Variant.VECTOR_FILTER_RERANK, SyntheticQuestions.S03_QUERY));
            String second = fingerprint(new VariantEngine(retriever, params)
                    .run(Variant.VECTOR_FILTER_RERANK, SyntheticQuestions.S03_QUERY));
            assertEquals(first, second);
        }
    }

    @Test
    void nonL2IndexIsRejectedBeforeSimilarity() throws Exception {
        SyntheticIndexFixture.Fixture nonL2 = SyntheticIndexFixture.createWithMeta(
                tempDir.resolve("normalize-none"), "structured", "none");
        try (RetrieverFactory.OpenedIndexes opened = RetrieverFactory.openAll(
                List.of(nonL2.dir()), RetrieverFactory.HASH_256, null, true, true)) {
            RetrievalException error = assertThrows(RetrievalException.class,
                    () -> new VariantEngine(opened.retrievers().get(0), params(6, 5, 5, 0.35))
                            .run(Variant.VECTOR, SyntheticQuestions.S01_QUERY));
            assertEquals(RetrievalException.Kind.SIMILARITY, error.kind());
            assertTrue(error.getMessage().contains("normalize=l2"), error.getMessage());
        }
    }

    @Test
    void blankAndTermlessQueriesAreRejected() throws Exception {
        try (RetrieverFactory.OpenedIndexes opened = open()) {
            IndexRetriever retriever = opened.retrievers().get(0);
            VariantEngine engine = new VariantEngine(retriever, params(6, 5, 5, 0.35));
            RetrievalException blank = assertThrows(RetrievalException.class,
                    () -> engine.run(Variant.VECTOR, "   "));
            assertEquals(RetrievalException.Kind.QUERY, blank.kind());

            RetrievalException termless = assertThrows(RetrievalException.class,
                    () -> engine.run(Variant.HYBRID_BM25, "!!!"));
            assertEquals(RetrievalException.Kind.QUERY, termless.kind());
        }
    }

    @Test
    void fixtureRequiresExplicitAllowFlag() {
        RetrievalException error = assertThrows(RetrievalException.class,
                () -> RetrieverFactory.openAll(List.of(fixture.dir()),
                        RetrieverFactory.HASH_256, null, false, true));
        assertEquals(RetrievalException.Kind.CONFIG, error.kind());
        assertTrue(error.getMessage().contains("--allow-fixture-index"), error.getMessage());
    }

    private static List<String> ids(VariantRun run) {
        return run.hits().stream().map(RetrievalHit::chunkId).toList();
    }

    private static String fingerprint(VariantRun run) {
        StringBuilder builder = new StringBuilder();
        for (RetrievalHit hit : run.hits()) {
            builder.append(hit.chunkId()).append(':')
                    .append(hit.vectorSimilarity()).append(':')
                    .append(hit.rerankScore()).append(';');
        }
        return builder.append("filtered=").append(run.filteredOut()).toString();
    }

    private static Set<String> tokens(Analyzer analyzer, String text) throws IOException {
        Set<String> result = new LinkedHashSet<>();
        try (TokenStream stream = analyzer.tokenStream("field", text)) {
            CharTermAttribute term = stream.addAttribute(CharTermAttribute.class);
            stream.reset();
            while (stream.incrementToken()) {
                if (term.length() >= 2) {
                    result.add(term.toString());
                }
            }
            stream.end();
        }
        return result;
    }

    private static int overlap(Set<String> query, Set<String> field) {
        int count = 0;
        for (String token : query) {
            if (field.contains(token)) {
                count++;
            }
        }
        return count;
    }
}
