package com.ilyalivingstone.aiadvent.day22.retrieval;

import com.ilyalivingstone.aiadvent.day22.embed.Embedder;
import com.ilyalivingstone.aiadvent.day22.embed.HashingEmbedder;
import com.ilyalivingstone.aiadvent.day22.testutil.SyntheticIndexFixture;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.nio.file.Path;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

/** Проверки фабрики retriever'ов: режимы, ошибки модели и fixture-защита. */
class RetrieverFactoryTest {

    @TempDir
    Path tempDir;

    private SyntheticIndexFixture.Fixture fixture;

    @BeforeEach
    void setUp() throws Exception {
        fixture = SyntheticIndexFixture.create(tempDir.resolve("index"));
    }

    @Test
    void bm25ModeOpensWithoutModelAndVectors() throws Exception {
        try (HybridRetriever retriever = RetrieverFactory.open(
                fixture.dir(), RetrieverFactory.BM25, null, false, 5)) {
            assertFalse(retriever.retrieve("fixture", 5).isEmpty());
            assertEquals("index", retriever.indexId());
        }
    }

    @Test
    void bm25ModeWorksOnIndexWithoutVectors() throws Exception {
        SyntheticIndexFixture.Fixture withoutVectors =
                SyntheticIndexFixture.createWithoutVectors(tempDir.resolve("no-vectors"));
        try (HybridRetriever retriever = RetrieverFactory.bm25Only(
                withoutVectors.dir(), RetrievalConfig.defaults())) {
            assertFalse(retriever.retrieve("fixture", 3).isEmpty());
        }
    }

    @Test
    void hashEmbedderRequiresFixtureFlag() {
        RetrievalException error = assertThrows(RetrievalException.class,
                () -> RetrieverFactory.embedder(
                        RetrieverFactory.HASH_256, null, false));
        assertEquals(RetrievalException.Kind.CONFIG, error.kind());
        assertTrue(error.getMessage().contains("--allow-fixture-index"), error.getMessage());
    }

    @Test
    void hashEmbedderWorksInFixtureMode() throws Exception {
        Embedder embedder = RetrieverFactory.embedder(
                RetrieverFactory.HASH_256, null, true);
        assertEquals(256, embedder.dim());
        assertEquals("hash-256", embedder.name());
        try (HybridRetriever retriever = new HybridRetriever(
                fixture.dir(), embedder, RetrievalConfig.defaults().withAllowFixtureIndex(true))) {
            assertFalse(retriever.retrieve("fixture", 3).isEmpty());
        }
    }

    @Test
    void unknownEmbedderIsConfigError() {
        RetrievalException error = assertThrows(RetrievalException.class,
                () -> RetrieverFactory.embedder("some-model", null, false));
        assertEquals(RetrievalException.Kind.CONFIG, error.kind());
    }

    @Test
    void missingBgeModelIsModelError() {
        RetrievalException error = assertThrows(RetrievalException.class,
                () -> RetrieverFactory.embedder(
                        RetrieverFactory.BGE_M3, tempDir.resolve("no-model"), false));
        assertEquals(RetrievalException.Kind.MODEL, error.kind());
        assertTrue(error.getMessage().contains("bge-m3"), error.getMessage());
    }

    @Test
    void configRejectsCandidatePoolSmallerThanTopK() {
        assertThrows(IllegalArgumentException.class,
                () -> new RetrievalConfig(5, 3, 60, true, true, true, false));
        assertThrows(IllegalArgumentException.class,
                () -> new RetrievalConfig(0, 50, 60, true, true, true, false));
        assertThrows(IllegalArgumentException.class,
                () -> new RetrievalConfig(5, 50, 0, true, true, true, false));
        assertThrows(IllegalArgumentException.class,
                () -> new RetrievalConfig(5, 50, 60, false, false, true, false));
    }

    @Test
    void withTopKKeepsPoolAtLeastTopK() {
        RetrievalConfig config = RetrievalConfig.defaults().withCandidatePool(7).withTopK(10);
        assertEquals(10, config.topK());
        assertTrue(config.candidatePool() >= 10);
    }
}
