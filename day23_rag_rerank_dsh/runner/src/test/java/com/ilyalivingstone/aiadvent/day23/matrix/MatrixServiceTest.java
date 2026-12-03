package com.ilyalivingstone.aiadvent.day23.matrix;

import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.ilyalivingstone.aiadvent.day23.eval.Aggregate;
import com.ilyalivingstone.aiadvent.day23.eval.ItemResult;
import com.ilyalivingstone.aiadvent.day23.eval.RetrievalMetrics;
import com.ilyalivingstone.aiadvent.day23.retrieval.RetrievalHit;
import com.ilyalivingstone.aiadvent.day23.retrieval.RetrievalParams;
import com.ilyalivingstone.aiadvent.day23.retrieval.RetrieverFactory;
import com.ilyalivingstone.aiadvent.day23.retrieval.Variant;
import com.ilyalivingstone.aiadvent.day23.testutil.SyntheticIndexFixture;
import com.ilyalivingstone.aiadvent.day23.testutil.SyntheticQuestions;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

/** Offline-проверки матрицы, агрегатов и merge на двух synthetic-индексах. */
class MatrixServiceTest {

    private static final RetrievalParams PARAMS =
            new RetrievalParams(6, 6, 5, 0.35, RetrievalParams.RRF_K);

    @TempDir
    Path tempDir;

    private RetrieverFactory.OpenedIndexes opened;
    private MatrixService service;

    @BeforeEach
    void setUp() throws Exception {
        SyntheticIndexFixture.Fixture s1 = SyntheticIndexFixture.createWithMeta(
                tempDir.resolve("index-s1"), "structured", "l2");
        SyntheticIndexFixture.Fixture s2 = SyntheticIndexFixture.createWithMeta(
                tempDir.resolve("index-s2"), "fixed", "l2");
        opened = RetrieverFactory.openAll(List.of(s1.dir(), s2.dir()),
                RetrieverFactory.HASH_256, null, true, true);
        service = new MatrixService(opened.retrievers());
    }

    @AfterEach
    void tearDown() {
        if (opened != null) {
            opened.close();
        }
    }

    @Test
    void batchHasCanonicalOrderAndIndependentMetrics() throws Exception {
        ObjectNode request = SyntheticQuestions.batchRequest(
                SyntheticQuestions.all(), List.of("s2", "s1"),
                List.of("hybrid-bm25", "vector-rewrite", "vector", "vector-filter-rerank"),
                PARAMS, SyntheticQuestions.rewrites());

        BatchResult result = service.batch(request);
        assertEquals(24, result.items().size(), "3 вопроса × 2 индекса × 4 варианта");

        List<String> order = result.items().stream()
                .map(item -> item.questionId() + "|" + item.index() + "|" + item.variant().id())
                .toList();
        List<String> expected = new ArrayList<>();
        for (SyntheticQuestions.Q question : SyntheticQuestions.all()) {
            for (String index : List.of("s1", "s2")) {
                for (Variant variant : Variant.canonical()) {
                    expected.add(question.id() + "|" + index + "|" + variant.id());
                }
            }
        }
        assertEquals(expected, order);

        for (ItemResult item : result.items()) {
            assertTrue(item.ok(), item.questionId() + "/" + item.index() + "/" + item.variant()
                    + " должен быть evaluated");
            assertEquals(item.variant() == Variant.VECTOR_REWRITE, item.rewritten());
            assertNotNull(item.queryHash());
            assertEquals(12, item.queryHash().length());
            assertEquals(PARAMS, item.params());
            assertSelfConsistent(item);
        }

        assertEquals(8, result.aggregates().size());
        for (Aggregate aggregate : result.aggregates()) {
            assertEquals(3, aggregate.planned());
            assertEquals(3, aggregate.evaluated());
            assertEquals(0, aggregate.errors());
            assertEquals(aggregate.variant().equals("vector")
                    || aggregate.variant().equals("vector-filter-rerank")
                    || aggregate.variant().equals("hybrid-bm25")
                    || aggregate.variant().equals("vector-rewrite"), true);
        }
        assertEquals("structured", aggregate(result, "vector", "s1").strategy());
        assertEquals("fixed", aggregate(result, "vector", "s2").strategy());
    }

    @Test
    void aggregatesRecomputeFromItems() throws Exception {
        ObjectNode request = SyntheticQuestions.batchRequest(
                SyntheticQuestions.all(), List.of("s1"),
                List.of("vector", "vector-filter-rerank", "hybrid-bm25"), PARAMS);
        BatchResult result = service.batch(request);

        for (Aggregate aggregate : result.aggregates()) {
            Variant variant = Variant.fromId(aggregate.variant());
            List<ItemResult> items = result.items().stream()
                    .filter(item -> item.variant() == variant && item.index().equals(aggregate.index()))
                    .toList();
            int hitPost = 0;
            int covPost = 0;
            double mrrSum = 0;
            int noise = 0;
            int returned = 0;
            for (ItemResult item : items) {
                RetrievalMetrics.ItemMetrics metrics = item.metrics();
                if (metrics.hitAtPostTopK()) {
                    hitPost++;
                }
                if (metrics.coverageAtPostTopK()) {
                    covPost++;
                }
                mrrSum += metrics.mrrContribution();
                noise += metrics.noiseCount();
                returned += item.returned().size();
            }
            assertEquals(hitPost, aggregate.hitAtPostTopK());
            assertEquals(covPost, aggregate.coverageAtPostTopK());
            assertEquals(mrrSum, aggregate.mrrSum(), 1e-9);
            assertEquals(noise, aggregate.noiseCountTotal());
            assertEquals(returned, aggregate.returnedTotal());
            assertEquals(returned / 3.0, aggregate.returnedMean(), 1e-6);
        }
    }

    @Test
    void thresholdCanEmptyReturnedButItemStaysEvaluated() throws Exception {
        RetrievalParams strict = new RetrievalParams(6, 6, 5, 1.0, RetrievalParams.RRF_K);
        ObjectNode request = SyntheticQuestions.batchRequest(
                SyntheticQuestions.all().subList(0, 1), List.of("s1"),
                List.of("vector-filter-rerank"), strict);
        BatchResult result = service.batch(request);
        ItemResult item = result.items().get(0);
        assertTrue(item.ok(), "пустой результат фильтра — не ошибка");
        assertTrue(item.returned().isEmpty(), "фильтр не делает fallback");
        assertEquals(6, item.filteredOut());
        assertFalse(item.metrics().hitAtPostTopK());
        assertEquals(0, item.metrics().noiseCount());
        assertEquals(0.0, item.metrics().mrrContribution());
        Aggregate aggregate = result.aggregates().get(0);
        assertEquals(1, aggregate.evaluated());
        assertEquals(0, aggregate.errors());
        assertEquals(6, aggregate.filteredOutTotal());
        assertEquals(6.0, aggregate.filteredOutMean(), 1e-12);
        assertEquals(0.0, aggregate.returnedMean());
    }

    @Test
    void rewrittenMissingIsItemErrorAndExcludedFromAggregate() throws Exception {
        ObjectNode request = SyntheticQuestions.batchRequest(
                SyntheticQuestions.all().subList(0, 2), List.of("s1"),
                List.of("vector-rewrite"), PARAMS);

        BatchResult result = service.batch(request);
        assertEquals(2, result.items().size());
        for (ItemResult item : result.items()) {
            assertFalse(item.ok());
            assertEquals("rewrite_missing", item.errorCode());
            assertTrue(item.rewritten());
            assertNull(item.queryHash());
            assertTrue(item.returned().isEmpty());
            assertNull(item.metrics());
        }
        Aggregate aggregate = result.aggregates().get(0);
        assertEquals("vector-rewrite", aggregate.variant());
        assertEquals(2, aggregate.planned());
        assertEquals(0, aggregate.evaluated());
        assertEquals(2, aggregate.errors());
        assertEquals(0.0, aggregate.mrr());
        assertEquals(0.0, aggregate.mrrSum());
        assertEquals(0.0, aggregate.noiseRatioMean());
        assertEquals(0.0, aggregate.returnedMean());
        assertEquals(0.0, aggregate.filteredOutMean());
    }

    @Test
    void goldIsReadPerIndex() throws Exception {
        ObjectNode request = singleQuestionRequest("s01", SyntheticQuestions.S01_QUERY,
                List.of("s2", "s1"), List.of("vector"), PARAMS,
                Map.of("s1", List.of("0000000000000002"),
                        "s2", List.of("0000000000000004")));

        BatchResult result = service.batch(request);
        assertEquals(List.of("s1", "s2"), result.indexes().stream().map(IndexInfo::id).toList());
        ItemResult s1 = result.items().get(0);
        ItemResult s2 = result.items().get(1);
        assertEquals("s1", s1.index());
        assertEquals("s2", s2.index());
        assertEquals(1, s1.metrics().firstRequiredRank());
        assertEquals(1.0, s1.metrics().mrrContribution(), 1e-12);
        assertTrue(s1.metrics().hitAtPostTopK());
        assertTrue(!s2.metrics().hitAtPostTopK() || s2.metrics().firstRequiredRank() > 1,
                "gold s2 (0004) не должен совпасть с top-1 чанком s1 (0002)");
    }

    @Test
    void mergeAcrossBatchChunksRecomputesMeans() throws Exception {
        ObjectNode firstRequest = SyntheticQuestions.batchRequest(
                SyntheticQuestions.all().subList(0, 1), List.of("s1"),
                List.of("vector-filter-rerank"), PARAMS);
        ObjectNode secondRequest = SyntheticQuestions.batchRequest(
                SyntheticQuestions.all().subList(1, 3), List.of("s1"),
                List.of("vector-filter-rerank"), PARAMS);
        Aggregate first = service.batch(firstRequest).aggregates().get(0);
        Aggregate second = service.batch(secondRequest).aggregates().get(0);
        Aggregate merged = Aggregate.merge(List.of(first, second));

        BatchResult full = service.batch(SyntheticQuestions.batchRequest(
                SyntheticQuestions.all(), List.of("s1"),
                List.of("vector-filter-rerank"), PARAMS));
        Aggregate expected = full.aggregates().get(0);

        assertEquals(expected.planned(), merged.planned());
        assertEquals(expected.evaluated(), merged.evaluated());
        assertEquals(expected.errors(), merged.errors());
        assertEquals(expected.hitAtPostTopK(), merged.hitAtPostTopK());
        assertEquals(expected.coverageAtPostTopK(), merged.coverageAtPostTopK());
        assertEquals(expected.mrrSum(), merged.mrrSum(), 1e-9);
        assertEquals(expected.mrr(), merged.mrr(), 1e-6);
        assertEquals(expected.noiseCountTotal(), merged.noiseCountTotal());
        assertEquals(expected.noiseRatioMean(), merged.noiseRatioMean(), 1e-5);
        assertEquals(expected.filteredOutTotal(), merged.filteredOutTotal());
        assertEquals(expected.filteredOutMean(), merged.filteredOutMean(), 1e-6);
        assertEquals(expected.returnedTotal(), merged.returnedTotal());
        assertEquals(expected.returnedMean(), merged.returnedMean(), 1e-6);
    }

    @Test
    void searchUsesVectorPipelineAndValidatesRequest() throws Exception {
        ObjectNode request = SyntheticQuestions.MAPPER.createObjectNode();
        request.put("index", "s1");
        request.put("query", SyntheticQuestions.S01_QUERY);
        request.put("top_k", 2);
        request.put("similarity_threshold", 0.0);
        SearchResult result = service.search(request);
        assertEquals(2, result.hits().size());
        assertEquals("0000000000000002", result.hits().get(0).chunkId());
        assertEquals(2, result.topK());
        assertEquals("s1", result.index().id());
        assertEquals("l2", result.index().normalize());

        RequestException badTop = assertThrows(RequestException.class, () -> {
            ObjectNode bad = request.deepCopy();
            bad.put("top_k", 0);
            service.search(bad);
        });
        assertEquals(400, badTop.status());

        RequestException unknown = assertThrows(RequestException.class, () -> {
            ObjectNode bad = request.deepCopy();
            bad.put("index", "missing");
            service.search(bad);
        });
        assertEquals("index_unknown", unknown.code());
    }

    @Test
    void requestValidationRejectsMalformedMatrix() {
        assertInvalid(copyWithout("questions"));
        assertInvalid(copyWithout("indexes"));
        assertInvalid(copyWithout("variants"));

        ObjectNode unknownVariant = baseRequest();
        unknownVariant.putArray("variants").add("dense");
        assertInvalid(unknownVariant);

        ObjectNode unknownIndex = baseRequest();
        unknownIndex.putArray("indexes").add("s3");
        assertInvalid(unknownIndex);

        ObjectNode badTopK = baseRequest();
        ObjectNode params = badTopK.putObject("params");
        params.put("preTopK", 2);
        params.put("postTopK", 5);
        assertInvalid(badTopK);

        ObjectNode badThreshold = baseRequest();
        badThreshold.putObject("params").put("similarityThreshold", 1.5);
        assertInvalid(badThreshold);

        ObjectNode badRrf = baseRequest();
        badRrf.putObject("params").put("rrfK", 61);
        assertInvalid(badRrf);

        ObjectNode missingGold = baseRequest();
        ((ObjectNode) missingGold.path("questions").get(0).path("gold")).remove("s2");
        assertInvalid(missingGold);

        ObjectNode badChunkId = baseRequest();
        ((ObjectNode) badChunkId.path("questions").get(0).path("gold").path("s1"))
                .putArray("chunk_ids").add("not-a-chunk");
        assertInvalid(badChunkId);

        ObjectNode duplicate = baseRequest();
        ArrayNode questions = (ArrayNode) duplicate.path("questions");
        questions.add(questions.get(0));
        assertInvalid(duplicate);

        ObjectNode rewrittenNotString = baseRequest();
        rewrittenNotString.putObject("rewritten_queries").put("s01", 42);
        assertInvalid(rewrittenNotString);
    }

    @Test
    void nonL2IndexRejectsBatchAndSearchWith409() throws Exception {
        SyntheticIndexFixture.Fixture nonL2 = SyntheticIndexFixture.createWithMeta(
                tempDir.resolve("index-non-l2"), "structured", "none");
        try (RetrieverFactory.OpenedIndexes bad = RetrieverFactory.openAll(
                List.of(nonL2.dir()), RetrieverFactory.HASH_256, null, true, true)) {
            MatrixService badService = new MatrixService(bad.retrievers());
            ObjectNode request = SyntheticQuestions.batchRequest(
                    SyntheticQuestions.all().subList(0, 1), List.of("index-non-l2"),
                    List.of("vector"), PARAMS);
            RequestException error = assertThrows(RequestException.class,
                    () -> badService.batch(request));
            assertEquals(409, error.status());
            assertEquals("unsupported_index_similarity", error.code());

            ObjectNode search = SyntheticQuestions.MAPPER.createObjectNode();
            search.put("index", "index-non-l2");
            search.put("query", SyntheticQuestions.S01_QUERY);
            RequestException searchError = assertThrows(RequestException.class,
                    () -> badService.search(search));
            assertEquals(409, searchError.status());
        }
    }

    private void assertInvalid(ObjectNode request) {
        RequestException error = assertThrows(RequestException.class, () -> service.batch(request),
                "ожидался 400 invalid_request");
        assertEquals(400, error.status());
        assertEquals("invalid_request", error.code());
    }

    private ObjectNode baseRequest() {
        return SyntheticQuestions.batchRequest(
                SyntheticQuestions.all().subList(0, 1), List.of("s1", "s2"),
                List.of("vector"), PARAMS);
    }

    private ObjectNode copyWithout(String field) {
        ObjectNode request = baseRequest();
        request.remove(field);
        return request;
    }

    private static void assertSelfConsistent(ItemResult item) {
        BatchQuestion.Gold gold = new BatchQuestion.Gold(goldFor(item), requiredFor(item));
        List<String> returned = item.returned().stream().map(RetrievalHit::chunkId).toList();
        RetrievalMetrics.ItemMetrics expected = RetrievalMetrics.evaluate(
                returned, gold.requiredChunkIds(), gold.chunkIds(), item.params().postTopK());
        assertEquals(expected.requiredRanks(), item.metrics().requiredRanks());
        assertEquals(expected.firstRequiredRank(), item.metrics().firstRequiredRank());
        assertEquals(expected.hitAt1(), item.metrics().hitAt1());
        assertEquals(expected.hitAt3(), item.metrics().hitAt3());
        assertEquals(expected.hitAt5(), item.metrics().hitAt5());
        assertEquals(expected.hitAtPostTopK(), item.metrics().hitAtPostTopK());
        assertEquals(expected.coverageAt1(), item.metrics().coverageAt1());
        assertEquals(expected.coverageAt3(), item.metrics().coverageAt3());
        assertEquals(expected.coverageAt5(), item.metrics().coverageAt5());
        assertEquals(expected.coverageAtPostTopK(), item.metrics().coverageAtPostTopK());
        assertEquals(expected.noiseCount(), item.metrics().noiseCount());
        assertEquals(expected.noiseRatio(), item.metrics().noiseRatio(), 1e-12);
        assertEquals(expected.mrrContribution(), item.metrics().mrrContribution(), 1e-12);
    }

    private static List<String> goldFor(ItemResult item) {
        return switch (item.questionId()) {
            case "s01" -> List.of("0000000000000002");
            case "s02" -> List.of("0000000000000004");
            case "s03" -> List.of("0000000000000005");
            default -> throw new IllegalArgumentException(item.questionId());
        };
    }

    private static List<String> requiredFor(ItemResult item) {
        return goldFor(item);
    }

    private static Aggregate aggregate(BatchResult result, String variant, String index) {
        return result.aggregates().stream()
                .filter(item -> item.variant().equals(variant) && item.index().equals(index))
                .findFirst()
                .orElseThrow();
    }

    private static ObjectNode singleQuestionRequest(String id, String query, List<String> indexes,
                                                   List<String> variants, RetrievalParams params,
                                                   Map<String, List<String>> goldByIndex) {
        ObjectNode root = SyntheticQuestions.MAPPER.createObjectNode();
        root.put("schema_version", 1);
        ObjectNode question = root.putArray("questions").addObject();
        question.put("id", id);
        question.put("query", query);
        ObjectNode gold = question.putObject("gold");
        goldByIndex.forEach((index, chunkIds) -> {
            ObjectNode item = gold.putObject(index);
            ArrayNode chunks = item.putArray("chunk_ids");
            chunkIds.forEach(chunks::add);
            ArrayNode required = item.putArray("required_chunk_ids");
            chunkIds.forEach(required::add);
        });
        ArrayNode indexArray = root.putArray("indexes");
        indexes.forEach(indexArray::add);
        ArrayNode variantArray = root.putArray("variants");
        variants.forEach(variantArray::add);
        root.set("params", SyntheticQuestions.params(params));
        return root;
    }
}
