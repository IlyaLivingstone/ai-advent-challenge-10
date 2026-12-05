package com.ilyalivingstone.aiadvent.day25.retrieval;

import com.ilyalivingstone.aiadvent.day25.testutil.SyntheticIndexFixture;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.nio.file.Path;
import java.util.List;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

/** Offline-проверки vector retrieval, similarity semantics и chunk provenance. */
class VectorRetrieverTest {

    private static final String QUERY = "fixture corpus keeps raw evidence for 14 days";

    @TempDir
    Path tempDir;

    private RetrieverFactory.OpenedIndexes opened;

    @BeforeEach
    void setUp() throws Exception {
        SyntheticIndexFixture.Fixture fixture = SyntheticIndexFixture.create(
                tempDir.resolve("fixture"));
        opened = RetrieverFactory.openAll(List.of(fixture.dir()),
                RetrieverFactory.HASH_256, null, true, true);
    }

    @AfterEach
    void tearDown() {
        if (opened != null) {
            opened.close();
        }
    }

    @Test
    void knnReturnsDeterministicOrderedHitsWithExactSimilarity() throws Exception {
        VectorRetriever retriever = opened.retrievers().get(0);
        List<RetrievalHit> hits = retriever.knn(QUERY, 5);
        assertEquals(5, hits.size());

        double previous = 1.1;
        for (RetrievalHit hit : hits) {
            assertTrue(hit.vectorSimilarity() <= previous,
                    "порядок по vector_similarity desc");
            previous = hit.vectorSimilarity();
            assertEquals(Scores.round6(2.0 * hit.vectorScore() - 1.0),
                    hit.vectorSimilarity(), 2e-6,
                    "vector_similarity = 2*score-1, 6 знаков");
            assertFalse(hit.toString().contains(hit.text()),
                    "toString не должен печатать текст чанка");
        }

        List<RetrievalHit> second = retriever.knn(QUERY, 5);
        assertEquals(ids(hits), ids(second), "повторный kNN должен быть детерминированным");
        List<RetrievalHit> upToTen = retriever.knn(QUERY, 10);
        assertTrue(upToTen.size() >= 5 && upToTen.size() <= 8);
    }

    @Test
    void knnRejectsInvalidQueryAndTopK() throws Exception {
        VectorRetriever retriever = opened.retrievers().get(0);
        assertThrows(RetrievalException.class, () -> retriever.knn("", 5));
        assertThrows(RetrievalException.class, () -> retriever.knn("   ", 5));
        assertThrows(RetrievalException.class, () -> retriever.knn("q".repeat(4001), 5));
        assertThrows(RetrievalException.class, () -> retriever.knn(QUERY, 0));
        assertThrows(RetrievalException.class, () -> retriever.knn(QUERY, 11));
    }

    @Test
    void cosineSemanticsRequiresL2Normalization() throws Exception {
        opened.retrievers().get(0).requireCosineSemantics();

        SyntheticIndexFixture.Fixture nonL2 = SyntheticIndexFixture.createWithMeta(
                tempDir.resolve("index-non-l2"), "structured", "none");
        try (RetrieverFactory.OpenedIndexes bad = RetrieverFactory.openAll(
                List.of(nonL2.dir()), RetrieverFactory.HASH_256, null, true, true)) {
            RetrievalException error = assertThrows(RetrievalException.class,
                    () -> bad.retrievers().get(0).requireCosineSemantics());
            assertEquals(RetrievalException.Kind.SIMILARITY, error.kind());
        }
    }

    @Test
    void metadataIsPublishedWithoutPathOrText() throws Exception {
        VectorRetriever retriever = opened.retrievers().get(0);
        IndexInfo info = retriever.info();
        assertEquals("fixture", info.id());
        assertEquals("structured", info.strategy());
        assertEquals(8, info.chunks());
        assertEquals("hash-256", info.embedder());
        assertEquals(256, info.dim());
        assertEquals("l2", info.normalize());
        assertFalse(info.toString().contains("docs/"), "IndexInfo не содержит путь/текст");
    }

    private static List<String> ids(List<RetrievalHit> hits) {
        return hits.stream().map(RetrievalHit::chunkId).toList();
    }
}
