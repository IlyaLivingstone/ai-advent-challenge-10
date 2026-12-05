package com.ilyalivingstone.aiadvent.day25.index;

import com.ilyalivingstone.aiadvent.day25.retrieval.RetrievalException;
import com.ilyalivingstone.aiadvent.day25.retrieval.RetrieverFactory;
import org.junit.jupiter.api.Test;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

/** Offline-проверки сборки Lucene-индекса из fixture-источника (контракт §10.1). */
class FixtureIndexBuilderTest {

    private static final Path SOURCE = Path.of("testdata", "synthetic");

    @Test
    void buildsReusableLuceneIndexFromFixtureSource() throws Exception {
        Path built = FixtureIndexBuilder.ensureLuceneIndex(
                SOURCE, FixtureIndexBuilder.FIXTURE_EMBEDDER, true);
        assertNotEquals(SOURCE.toAbsolutePath().normalize(), built);
        assertTrue(Files.isRegularFile(IndexFiles.meta(built)));
        assertEquals("hash-256", IndexMeta.read(built).embedder());
        assertEquals("l2", IndexMeta.read(built).normalize());
        assertEquals(8, IndexMeta.read(built).chunks());

        try (RetrieverFactory.OpenedIndexes opened = RetrieverFactory.openAll(
                List.of(built), RetrieverFactory.HASH_256, null, true, true)) {
            assertEquals("synthetic", opened.retrievers().get(0).indexId());
            assertEquals(8, opened.retrievers().get(0).info().chunks());
            assertEquals("0000000000000001",
                    opened.retrievers().get(0)
                            .knn("retention policy keeps raw evidence for fourteen days", 1)
                            .get(0).chunkId());
        }

        Path again = FixtureIndexBuilder.ensureLuceneIndex(
                SOURCE, FixtureIndexBuilder.FIXTURE_EMBEDDER, true);
        assertEquals(built, again, "temp-индекс переиспользуется по SHA-256 содержимого");
    }

    @Test
    void fixtureSourceRequiresHashEmbedder() {
        RetrievalException error = assertThrows(RetrievalException.class,
                () -> FixtureIndexBuilder.ensureLuceneIndex(SOURCE, RetrieverFactory.BGE_M3, true));
        assertEquals(RetrievalException.Kind.CONFIG, error.kind());
    }

    @Test
    void fixtureSourceIsIgnoredWithoutAllowFixture() throws Exception {
        Path source = SOURCE.toAbsolutePath().normalize();
        assertEquals(source, FixtureIndexBuilder.ensureLuceneIndex(
                SOURCE, FixtureIndexBuilder.FIXTURE_EMBEDDER, false));
    }
}
