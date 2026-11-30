package com.ilyalivingstone.aiadvent.day21.index;

import com.ilyalivingstone.aiadvent.day21.embed.EmbeddingCacheReader;
import com.ilyalivingstone.aiadvent.day21.embed.Embedder;
import com.ilyalivingstone.aiadvent.day21.embed.HashingEmbedder;
import com.ilyalivingstone.aiadvent.day21.io.Sha256;
import com.ilyalivingstone.aiadvent.day21.model.Chunk;
import org.apache.lucene.index.DirectoryReader;
import org.apache.lucene.index.FieldInfo;
import org.apache.lucene.index.IndexableField;
import org.apache.lucene.index.StoredFields;
import org.apache.lucene.document.Document;
import org.apache.lucene.store.FSDirectory;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

class IndexBuilderTest {

    @TempDir
    Path temp;

    @Test
    void buildsMetaDocumentsAndVectors() throws Exception {
        Path chunks = TestChunks.write(temp.resolve("chunks.jsonl"), TestChunks.defaultChunks());
        Path indexDir = temp.resolve("index");
        try (Embedder embedder = new HashingEmbedder(64)) {
            LuceneIndexBuilder.Result result = TestChunks.build(indexDir, chunks, embedder);
            assertEquals(3, result.chunks());
            assertEquals(3, result.indexedDocuments());
            assertEquals(3, result.embedded());
            assertEquals(0, result.fromCache());
            assertEquals(64, result.dim());
            assertEquals("hash-64", result.embedder());
        }

        IndexMeta meta = IndexMeta.read(indexDir);
        assertEquals(3, meta.chunks());
        assertEquals(3, meta.indexedDocuments());
        assertEquals(64, meta.dim());
        assertEquals("hash-64", meta.embedder());
        assertEquals(EmbeddingContext.VERSION, meta.embeddingContext());
        assertEquals(EmbeddingContext.CACHE_KEY_PREFIX, meta.cacheKeyPrefix());
        assertEquals(512, meta.maxTokens());
        assertEquals(8, meta.batchSize());
        assertEquals("cls", meta.pooling());
        assertEquals("l2", meta.normalize());
        assertEquals("structured", meta.strategy());
        assertEquals(2, meta.sources().get("readme"));
        assertEquals(1, meta.sources().get("code"));
        assertTrue(meta.embedded() + meta.fromCache() == meta.chunks());
        assertEquals(Sha256.ofFile(chunks), meta.chunksSha256());
        assertEquals(Sha256.ofFile(IndexFiles.chunksCopy(indexDir)), meta.chunksSha256());

        try (DirectoryReader reader = DirectoryReader.open(FSDirectory.open(indexDir))) {
            assertEquals(3, reader.numDocs());
            StoredFields stored = reader.storedFields();
            Document first = stored.document(0);
            assertEquals("0000000000000001", first.get(Fields.S_CHUNK_ID));
            assertEquals("readme", first.get(Fields.S_SOURCE));
            assertEquals("Введение", first.get(Fields.S_TITLE));
            assertEquals("docs/intro.md", first.get(Fields.S_FILE));
            assertEquals("Введение", first.get(Fields.S_SECTION));
            assertEquals("structured", first.get(Fields.S_STRATEGY));
            assertEquals("false", first.get(Fields.S_SYNTHETIC));
            assertEquals(0, intField(first, Fields.S_START_CHAR));
            assertEquals(TestChunks.DOC_TEXT.length(), intField(first, Fields.S_END_CHAR));
            assertEquals("doc", first.get(Fields.S_TYPE));
            assertEquals(TestChunks.DOC_TEXT, first.get(Fields.S_TEXT));
            assertEquals(TestChunks.DOC_TEXT.length(), intField(first, Fields.S_CHARS));

            Document synthetic = stored.document(1);
            assertEquals("true", synthetic.get(Fields.S_SYNTHETIC));
            assertNull(synthetic.getField(Fields.S_START_CHAR));
            assertNull(synthetic.getField(Fields.S_END_CHAR));
            assertEquals("class-summary", synthetic.get(Fields.S_SYNTHETIC_REASON));
            assertEquals("false", synthetic.get(Fields.S_EXACT_SLICE));

            for (LeafInfo like : leafInfos(reader)) {
                assertNotNull(like.field(Fields.TITLE), "indexed title field");
                assertNotNull(like.field(Fields.SECTION), "indexed section field");
                assertNotNull(like.field(Fields.VECTOR), "vector field");
            }
        }

        EmbeddingCacheReader.Report cache = EmbeddingCacheReader.read(IndexFiles.cache(indexDir), 64);
        assertEquals(3, cache.records());
        for (EmbeddingCacheReader.Entry entry : cache.entries()) {
            assertTrue(entry.key().startsWith(EmbeddingContext.CACHE_KEY_PREFIX), entry.key());
            assertEquals(64, entry.vector().length);
        }

        // повторная сборка не пересчитывает векторы и даёт тот же бинарный кэш
        String cacheSha = Sha256.ofFile(IndexFiles.cache(indexDir));
        try (Embedder embedder = new HashingEmbedder(64)) {
            LuceneIndexBuilder.Result second = TestChunks.build(indexDir, chunks, embedder);
            assertEquals(0, second.embedded());
            assertEquals(3, second.fromCache());
        }
        assertEquals(cacheSha, Sha256.ofFile(IndexFiles.cache(indexDir)));
    }

    @Test
    void fixedStrategyIsRecorded() throws Exception {
        Path chunks = TestChunks.write(temp.resolve("fixed.jsonl"), TestChunks.fixedChunks());
        Path indexDir = temp.resolve("index-fixed");
        try (Embedder embedder = new HashingEmbedder(32)) {
            TestChunks.build(indexDir, chunks, embedder);
        }
        IndexMeta meta = IndexMeta.read(indexDir);
        assertEquals("fixed", meta.strategy());
        IndexVerifier.Report report = IndexVerifier.verify(indexDir, null, false);
        assertTrue(report.ok(), report.failures().toString());
    }

    @Test
    void rejectsChunkWithoutSection() throws Exception {
        Chunk broken = new Chunk("0000000000000001", "docs/a.md", "doc", "doc-section", "A", null,
                "A", null, 1, 2, "text", "readme", null, "structured", false, null, 0, 4);
        Path chunks = TestChunks.write(temp.resolve("broken-section.jsonl"), List.of(broken));
        try (Embedder embedder = new HashingEmbedder(8)) {
            assertThrows(ChunkJsonlReader.ChunkFormatException.class,
                    () -> TestChunks.build(temp.resolve("index"), chunks, embedder));
        }
    }

    @Test
    void rejectsChunkWithoutStrategy() throws Exception {
        Chunk broken = new Chunk("0000000000000001", "docs/a.md", "doc", "doc-section", "A", null,
                "A", null, 1, 2, "text", "readme", "A", null, false, null, 0, 4);
        Path chunks = TestChunks.write(temp.resolve("broken-strategy.jsonl"), List.of(broken));
        try (Embedder embedder = new HashingEmbedder(8)) {
            assertThrows(ChunkJsonlReader.ChunkFormatException.class,
                    () -> TestChunks.build(temp.resolve("index"), chunks, embedder));
        }
    }

    @Test
    void rejectsNonSyntheticChunkWithoutOffsets() throws Exception {
        Chunk broken = new Chunk("0000000000000001", "docs/a.md", "doc", "doc-section", "A", null,
                "A", null, 1, 2, "text", "readme", "A", "structured", false, null, null, null);
        Path chunks = TestChunks.write(temp.resolve("broken-offsets.jsonl"), List.of(broken));
        try (Embedder embedder = new HashingEmbedder(8)) {
            assertThrows(ChunkJsonlReader.ChunkFormatException.class,
                    () -> TestChunks.build(temp.resolve("index"), chunks, embedder));
        }
    }

    @Test
    void rejectsSyntheticChunkWithoutReason() throws Exception {
        Chunk broken = new Chunk("0000000000000001", "src/a/A.java", "code", "class", "A", "a.A",
                "class A", null, 1, 2, "summary", "code", "a.A", "structured", true, null, null, null);
        Path chunks = TestChunks.write(temp.resolve("broken-reason.jsonl"), List.of(broken));
        try (Embedder embedder = new HashingEmbedder(8)) {
            assertThrows(ChunkJsonlReader.ChunkFormatException.class,
                    () -> TestChunks.build(temp.resolve("index"), chunks, embedder));
        }
    }

    @Test
    void rejectsMixedStrategies() throws Exception {
        List<Chunk> mixed = List.of(
                TestChunks.defaultChunks().getFirst(),
                TestChunks.fixedChunks().getFirst());
        Path chunks = TestChunks.write(temp.resolve("mixed.jsonl"), mixed);
        try (Embedder embedder = new HashingEmbedder(8)) {
            assertThrows(ChunkJsonlReader.ChunkFormatException.class,
                    () -> TestChunks.build(temp.resolve("index"), chunks, embedder));
        }
    }

    @Test
    void rejectsEmptyJsonl() throws Exception {
        Path chunks = temp.resolve("empty.jsonl");
        Files.writeString(chunks, "");
        try (Embedder embedder = new HashingEmbedder(8)) {
            assertThrows(java.io.IOException.class,
                    () -> TestChunks.build(temp.resolve("index"), chunks, embedder));
        }
    }

    @Test
    void contextIncludesSectionAndPath() {
        Chunk chunk = TestChunks.defaultChunks().getFirst();
        String context = EmbeddingContext.text(chunk);
        assertTrue(context.startsWith("docs/intro.md\nВведение\n"));
        assertTrue(context.endsWith(TestChunks.DOC_TEXT));
        assertEquals("d21-context-v1:0000000000000001", EmbeddingContext.cacheKey(chunk.id()));
        assertEquals(chunk.id(), EmbeddingContext.chunkIdFromCacheKey(EmbeddingContext.cacheKey(chunk.id())));
        assertNull(EmbeddingContext.chunkIdFromCacheKey("context-v1:0000000000000001"));
    }

    private record LeafInfo(org.apache.lucene.index.LeafReader reader) {
        FieldInfo field(String name) {
            return reader.getFieldInfos().fieldInfo(name);
        }
    }

    private static List<LeafInfo> leafInfos(DirectoryReader reader) {
        List<LeafInfo> infos = new java.util.ArrayList<>();
        reader.leaves().forEach(context -> infos.add(new LeafInfo(context.reader())));
        return infos;
    }

    static Integer intField(Document document, String name) {
        IndexableField field = document.getField(name);
        if (field == null) {
            return null;
        }
        return field.numericValue() == null ? null : field.numericValue().intValue();
    }

    @Test
    void storedLineAndCharFieldsAreNumeric() throws Exception {
        Path chunks = TestChunks.write(temp.resolve("chunks.jsonl"), TestChunks.defaultChunks());
        Path indexDir = temp.resolve("index");
        try (Embedder embedder = new HashingEmbedder(16)) {
            TestChunks.build(indexDir, chunks, embedder);
        }
        try (DirectoryReader reader = DirectoryReader.open(FSDirectory.open(indexDir))) {
            Document document = reader.storedFields().document(0);
            assertFalse(document.getField(Fields.S_START_LINE) == null);
            assertEquals(1, intField(document, Fields.S_START_LINE));
            assertEquals(3, intField(document, Fields.S_END_LINE));
            assertEquals(0, intField(document, Fields.S_START_CHAR));
            assertEquals(TestChunks.DOC_TEXT.length(), intField(document, Fields.S_END_CHAR));
        }
    }
}
