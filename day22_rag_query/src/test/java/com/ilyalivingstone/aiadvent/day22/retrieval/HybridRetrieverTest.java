package com.ilyalivingstone.aiadvent.day22.retrieval;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.ilyalivingstone.aiadvent.day22.embed.Embedder;
import com.ilyalivingstone.aiadvent.day22.embed.HashingEmbedder;
import com.ilyalivingstone.aiadvent.day22.testutil.SyntheticIndexFixture;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

/** Offline-проверки HybridRetriever на синтетическом Lucene-fixture. */
class HybridRetrieverTest {

    @TempDir
    Path tempDir;

    private SyntheticIndexFixture.Fixture fixture;

    @BeforeEach
    void setUp() throws Exception {
        fixture = SyntheticIndexFixture.create(tempDir.resolve("index"));
    }

    private static RetrievalConfig bm25Config() {
        return RetrievalConfig.defaults().withKnn(false).withAllowFixtureIndex(true);
    }

    private static RetrievalConfig hybridConfig() {
        return RetrievalConfig.defaults().withAllowFixtureIndex(true);
    }

    @Test
    void bm25FindsExpectedChunkWithMetadata() throws Exception {
        try (HybridRetriever retriever = new HybridRetriever(fixture.dir(), null, bm25Config())) {
            List<SearchHit> hits = retriever.retrieve(
                    "fixture corpus keeps raw evidence 14 days", 3);

            assertFalse(hits.isEmpty(), "BM25 должен найти чанк про 14 дней");
            SearchHit hit = hits.get(0);
            assertEquals("0000000000000002", hit.chunkId());
            assertEquals("article", hit.source());
            assertEquals("Synthetic fixture guide > Retention", hit.title());
            assertEquals("docs/fixture-guide.md", hit.file());
            assertEquals("Retention", hit.section());
            assertEquals(5, hit.startLine());
            assertEquals(7, hit.endLine());
            assertEquals("5-7", hit.lines());
            assertFalse(hit.synthetic());
            assertTrue(hit.text().contains("14 days"), "текст нужен prompt'у");
            assertEquals(1, hit.bm25Rank());
            assertNotNull(hit.bm25Score());
            assertTrue(hit.bm25Score() > 0);
            assertNull(hit.vectorRank(), "BM25-only не должен иметь векторного ранга");
            assertNull(hit.vectorScore());
            assertEquals(1.0 / 61.0, hit.rrfScore(), 1e-12);

            assertFalse(hit.toString().contains(hit.text()), "toString не должен печатать приватный текст");
            assertFalse(hit.toString().contains("14 days"));
            assertEquals("index", retriever.indexId());
        }
    }

    @Test
    void hybridFusesBm25AndVectorWithRrf() throws Exception {
        try (HybridRetriever retriever = new HybridRetriever(
                fixture.dir(), new HashingEmbedder(SyntheticIndexFixture.DIM), hybridConfig())) {
            List<SearchHit> hits = retriever.retrieve(
                    "retrieval returns top-5 chunks and cites sources", 3);

            assertFalse(hits.isEmpty());
            SearchHit first = hits.get(0);
            assertEquals("0000000000000004", first.chunkId());
            assertNotNull(first.bm25Rank());
            assertNotNull(first.vectorRank());
            double expectedRrf = 1.0 / (60 + first.bm25Rank()) + 1.0 / (60 + first.vectorRank());
            assertEquals(expectedRrf, first.rrfScore(), 1e-12);
            assertEquals(1, first.bm25Rank());
            assertEquals(1, first.vectorRank());

            double previous = Double.MAX_VALUE;
            for (SearchHit hit : hits) {
                assertTrue(hit.rrfScore() <= previous + 1e-12,
                        "RRF должен быть отсортирован по убыванию");
                previous = hit.rrfScore();
                assertTrue(hit.bm25Rank() != null || hit.vectorRank() != null);
            }
        }
    }

    @Test
    void topKAndCandidatePoolAreRespected() throws Exception {
        try (HybridRetriever retriever = new HybridRetriever(
                fixture.dir(), new HashingEmbedder(SyntheticIndexFixture.DIM),
                hybridConfig().withTopK(3).withCandidatePool(3))) {
            assertEquals(2, retriever.retrieve("fixture", 2).size());
            assertEquals(3, retriever.retrieve("fixture", 3).size());
            assertEquals(6, retriever.retrieve("fixture", 20).size());
            assertThrows(RetrievalException.class, () -> retriever.retrieve("fixture", 21));
        }
    }

    @Test
    void retrievalIsDeterministic() throws Exception {
        RetrievalConfig config = hybridConfig();
        List<String> first;
        try (HybridRetriever retriever = new HybridRetriever(
                fixture.dir(), new HashingEmbedder(SyntheticIndexFixture.DIM), config)) {
            first = ids(retriever.retrieve("fixture pipeline failure policy", 5));
            assertEquals(first, ids(retriever.retrieve("fixture pipeline failure policy", 5)));
        }
        try (HybridRetriever second = new HybridRetriever(
                fixture.dir(), new HashingEmbedder(SyntheticIndexFixture.DIM), config)) {
            assertEquals(first, ids(second.retrieve("fixture pipeline failure policy", 5)));
        }
    }

    @Test
    void blankAndMalformedQueriesAreRejected() throws Exception {
        try (HybridRetriever retriever = new HybridRetriever(fixture.dir(), null, bm25Config())) {
            RetrievalException blank = assertThrows(RetrievalException.class,
                    () -> retriever.retrieve("   ", 5));
            assertEquals(RetrievalException.Kind.QUERY, blank.kind());

            RetrievalException malformed = assertThrows(RetrievalException.class,
                    () -> retriever.retrieve("!!!", 5));
            assertEquals(RetrievalException.Kind.QUERY, malformed.kind());

            RetrievalException nullQuery = assertThrows(RetrievalException.class,
                    () -> retriever.retrieve(null, 5));
            assertEquals(RetrievalException.Kind.QUERY, nullQuery.kind());
        }
    }

    @Test
    void emptyIndexReturnsEmptyListButDoesNotFail() throws Exception {
        SyntheticIndexFixture.Fixture empty = SyntheticIndexFixture.createEmpty(tempDir.resolve("empty"));
        try (HybridRetriever retriever = new HybridRetriever(empty.dir(), null, bm25Config())) {
            assertTrue(retriever.retrieve("fixture", 5).isEmpty());
        }
    }

    @Test
    void missingVectorsGiveClearKnnError() throws Exception {
        SyntheticIndexFixture.Fixture withoutVectors =
                SyntheticIndexFixture.createWithoutVectors(tempDir.resolve("no-vectors"));
        RetrievalException error = assertThrows(RetrievalException.class,
                () -> new HybridRetriever(withoutVectors.dir(),
                        new HashingEmbedder(SyntheticIndexFixture.DIM), hybridConfig()));
        assertEquals(RetrievalException.Kind.VECTORS, error.kind());
        assertTrue(error.getMessage().contains("нет векторов"), error.getMessage());
        assertTrue(error.getMessage().contains("BM25-only"), error.getMessage());
    }

    @Test
    void bm25OnlyWorksOnIndexWithoutVectors() throws Exception {
        SyntheticIndexFixture.Fixture withoutVectors =
                SyntheticIndexFixture.createWithoutVectors(tempDir.resolve("no-vectors-bm25"));
        try (HybridRetriever retriever = new HybridRetriever(withoutVectors.dir(), null, bm25Config())) {
            assertFalse(retriever.retrieve("fixture corpus evidence", 3).isEmpty());
        }
    }

    @Test
    void fixtureEmbedderRequiresExplicitAllowFlag() throws Exception {
        RetrievalException error = assertThrows(RetrievalException.class,
                () -> new HybridRetriever(fixture.dir(), new HashingEmbedder(SyntheticIndexFixture.DIM),
                        RetrievalConfig.defaults()));
        assertEquals(RetrievalException.Kind.CONFIG, error.kind());
        assertTrue(error.getMessage().contains("--allow-fixture-index"), error.getMessage());
    }

    @Test
    void embedderDimensionMismatchIsRejected() throws Exception {
        Embedder wrongDim = new Embedder() {
            @Override
            public String name() {
                return SyntheticIndexFixture.EMBEDDER;
            }

            @Override
            public int dim() {
                return 128;
            }

            @Override
            public float[] embed(String text) {
                return new float[128];
            }
        };
        RetrievalException error = assertThrows(RetrievalException.class,
                () -> new HybridRetriever(fixture.dir(), wrongDim, hybridConfig()));
        assertEquals(RetrievalException.Kind.VECTORS, error.kind());
        assertTrue(error.getMessage().contains("размерность"), error.getMessage());
    }

    @Test
    void shaMismatchIsIntegrityError() throws Exception {
        Path metaFile = fixture.dir().resolve("index-meta.json");
        ObjectMapper mapper = new ObjectMapper();
        ObjectNode meta = (ObjectNode) mapper.readTree(metaFile.toFile());
        meta.put("chunksSha256", "0".repeat(64));
        mapper.writerWithDefaultPrettyPrinter().writeValue(metaFile.toFile(), meta);

        RetrievalException error = assertThrows(RetrievalException.class,
                () -> new HybridRetriever(fixture.dir(), null, bm25Config()));
        assertEquals(RetrievalException.Kind.INTEGRITY, error.kind());
        assertTrue(error.getMessage().contains("SHA-256"), error.getMessage());
    }

    @Test
    void missingChunksJsonlIsIntegrityError() throws Exception {
        Files.delete(fixture.dir().resolve("chunks.jsonl"));
        RetrievalException error = assertThrows(RetrievalException.class,
                () -> new HybridRetriever(fixture.dir(), null, bm25Config()));
        assertEquals(RetrievalException.Kind.INTEGRITY, error.kind());
        assertTrue(error.getMessage().contains("chunks.jsonl"), error.getMessage());
    }

    @Test
    void missingIndexDirectoryIsIndexError() {
        RetrievalException error = assertThrows(RetrievalException.class,
                () -> new HybridRetriever(tempDir.resolve("absent"), null, bm25Config()));
        assertEquals(RetrievalException.Kind.INDEX, error.kind());
        assertTrue(error.getMessage().contains("нет каталога индекса"), error.getMessage());
    }

    @Test
    void retrieveAfterCloseFails() throws Exception {
        HybridRetriever retriever = new HybridRetriever(fixture.dir(), null, bm25Config());
        retriever.close();
        RetrievalException error = assertThrows(RetrievalException.class,
                () -> retriever.retrieve("fixture", 5));
        assertEquals(RetrievalException.Kind.CONFIG, error.kind());
    }

    @Test
    void indexIdAliasesAreDetected() {
        assertEquals("s1", HybridRetriever.indexIdOf(Path.of("data", "index-s1")));
        assertEquals("s2", HybridRetriever.indexIdOf(Path.of("some", "index-s2")));
        assertEquals("custom-index", HybridRetriever.indexIdOf(Path.of("tmp", "custom-index")));
    }

    private static List<String> ids(List<SearchHit> hits) {
        return hits.stream().map(SearchHit::chunkId).toList();
    }
}
