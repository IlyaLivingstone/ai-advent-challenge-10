package com.ilyalivingstone.aiadvent.day21.index;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.ilyalivingstone.aiadvent.day21.embed.Embedder;
import com.ilyalivingstone.aiadvent.day21.embed.EmbeddingCache;
import com.ilyalivingstone.aiadvent.day21.embed.HashingEmbedder;
import com.ilyalivingstone.aiadvent.day21.io.JsonlReader;
import com.ilyalivingstone.aiadvent.day21.io.Sha256;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

class ExportVectorsTest {

    private static final ObjectMapper MAPPER = new ObjectMapper();

    @TempDir
    Path temp;

    @Test
    void exportsDeterministicJsonlInChunkOrder() throws Exception {
        Path chunks = TestChunks.write(temp.resolve("chunks.jsonl"), TestChunks.defaultChunks());
        Path indexDir = temp.resolve("index");
        try (Embedder embedder = new HashingEmbedder(64)) {
            TestChunks.build(indexDir, chunks, embedder);
        }

        VectorExporter.Result result = VectorExporter.export(new VectorExporter.Options(
                indexDir, null, null, null, true, false, "chunks"));
        assertEquals(3, result.records());
        assertEquals(64, result.dim());
        assertEquals(List.of(), result.strictIssues());
        assertTrue(Files.isRegularFile(IndexFiles.vectors(indexDir)));
        assertTrue(Files.isRegularFile(IndexFiles.diagnostics(indexDir)));

        List<JsonNode> rows = JsonlReader.readObjects(IndexFiles.vectors(indexDir));
        assertEquals(3, rows.size());
        assertEquals("0000000000000001", rows.get(0).path("chunk_id").asText());
        assertEquals("0000000000000002", rows.get(1).path("chunk_id").asText());
        assertEquals("0000000000000003", rows.get(2).path("chunk_id").asText());
        for (JsonNode row : rows) {
            assertEquals(64, row.path("dim").asInt());
            assertEquals(64, row.path("vector").size());
        }

        String firstSha = result.sha256();
        VectorExporter.Result again = VectorExporter.export(new VectorExporter.Options(
                indexDir, null, null, null, true, false, "chunks"));
        assertEquals(firstSha, again.sha256());
        assertEquals(firstSha, Sha256.ofFile(IndexFiles.vectors(indexDir)));

        JsonNode diagnostics = MAPPER.readTree(IndexFiles.diagnostics(indexDir).toFile());
        assertEquals(3, diagnostics.path("export").path("records").asInt());
        assertEquals(64, diagnostics.path("export").path("dim").asInt());
        assertEquals(3, diagnostics.path("cache").path("records").asInt());
        assertEquals(0, diagnostics.path("cache").path("trailing_bytes").asInt());
        assertEquals(3, diagnostics.path("key_mapping").path("selected").asInt());
        assertEquals(0, diagnostics.path("strict_issues").size());
        assertEquals(EmbeddingContext.CACHE_KEY_PREFIX,
                diagnostics.path("key_mapping").path("expected_prefix").asText());
    }

    @Test
    void sortControlsOrder() throws Exception {
        List<com.ilyalivingstone.aiadvent.day21.model.Chunk> shuffled =
                new java.util.ArrayList<>(TestChunks.defaultChunks());
        java.util.Collections.reverse(shuffled);
        Path chunks = TestChunks.write(temp.resolve("chunks.jsonl"), shuffled);
        Path indexDir = temp.resolve("index");
        try (Embedder embedder = new HashingEmbedder(16)) {
            TestChunks.build(indexDir, chunks, embedder);
        }
        VectorExporter.export(new VectorExporter.Options(
                indexDir, null, null, null, true, false, "chunks"));
        List<JsonNode> chunkOrder = JsonlReader.readObjects(IndexFiles.vectors(indexDir));
        assertEquals("0000000000000003", chunkOrder.getFirst().path("chunk_id").asText());

        VectorExporter.export(new VectorExporter.Options(
                indexDir, null, null, null, true, false, "id"));
        List<JsonNode> idOrder = JsonlReader.readObjects(IndexFiles.vectors(indexDir));
        assertEquals("0000000000000001", idOrder.getFirst().path("chunk_id").asText());
        assertEquals("0000000000000003", idOrder.getLast().path("chunk_id").asText());
    }

    @Test
    void strictFailsWhenCacheIsMissingButLuceneStillExports() throws Exception {
        Path chunks = TestChunks.write(temp.resolve("chunks.jsonl"), TestChunks.defaultChunks());
        Path indexDir = temp.resolve("index");
        try (Embedder embedder = new HashingEmbedder(16)) {
            TestChunks.build(indexDir, chunks, embedder);
        }
        Files.delete(IndexFiles.cache(indexDir));

        VectorExporter.Result result = VectorExporter.export(new VectorExporter.Options(
                indexDir, null, null, null, true, false, "chunks"));
        assertEquals(3, result.records());
        assertFalse(result.strictIssues().isEmpty());
        assertTrue(result.strictIssues().stream().anyMatch(issue -> issue.contains("vectors.bin")),
                result.strictIssues().toString());
    }

    @Test
    void strictFailsWhenCacheHasNoVectorForChunk() throws Exception {
        Path chunks = TestChunks.write(temp.resolve("chunks.jsonl"), TestChunks.defaultChunks());
        Path indexDir = temp.resolve("index");
        try (Embedder embedder = new HashingEmbedder(16)) {
            TestChunks.build(indexDir, chunks, embedder);
        }
        EmbeddingCache cache = EmbeddingCache.load(IndexFiles.cache(indexDir), 16);
        cache.retainAll(List.of(EmbeddingContext.cacheKey("0000000000000001")));
        cache.save(IndexFiles.cache(indexDir));

        VectorExporter.Result result = VectorExporter.export(new VectorExporter.Options(
                indexDir, null, null, null, true, false, "chunks"));
        assertEquals(3, result.records());
        assertTrue(result.strictIssues().stream().anyMatch(issue -> issue.contains("without cache vector")),
                result.strictIssues().toString());
    }

    @Test
    void cacheOnlyKeysAreReported() throws Exception {
        Path chunks = TestChunks.write(temp.resolve("chunks.jsonl"), TestChunks.defaultChunks());
        Path indexDir = temp.resolve("index");
        try (Embedder embedder = new HashingEmbedder(16)) {
            TestChunks.build(indexDir, chunks, embedder);
        }
        EmbeddingCache cache = EmbeddingCache.load(IndexFiles.cache(indexDir), 16);
        cache.put(EmbeddingContext.cacheKey("ffffffffffffffff"), new float[16]);
        cache.save(IndexFiles.cache(indexDir));

        VectorExporter.Result result = VectorExporter.export(new VectorExporter.Options(
                indexDir, null, null, null, true, false, "chunks"));
        assertTrue(result.strictIssues().stream().anyMatch(issue -> issue.contains("cache-only")),
                result.strictIssues().toString());
        JsonNode diagnostics = MAPPER.readTree(IndexFiles.diagnostics(indexDir).toFile());
        assertEquals("ffffffffffffffff",
                diagnostics.path("key_mapping").path("cache_only").get(0).asText());
    }

    @Test
    void unmatchedVectorsCanBeIncluded() throws Exception {
        Path chunks = TestChunks.write(temp.resolve("chunks.jsonl"), TestChunks.defaultChunks());
        Path indexDir = temp.resolve("index");
        try (Embedder embedder = new HashingEmbedder(16)) {
            TestChunks.build(indexDir, chunks, embedder);
        }
        EmbeddingCache cache = EmbeddingCache.load(IndexFiles.cache(indexDir), 16);
        cache.put(EmbeddingContext.cacheKey("ffffffffffffffff"), new float[16]);
        cache.save(IndexFiles.cache(indexDir));

        VectorExporter.Result result = VectorExporter.export(new VectorExporter.Options(
                indexDir, null, null, null, false, true, "chunks"));
        assertEquals(4, result.records());
        assertTrue(result.strictIssues().stream().anyMatch(issue -> issue.contains("cache-only")));
    }

    @Test
    void rejectsIndexWithoutEmbeddings() throws Exception {
        Path chunks = TestChunks.write(temp.resolve("chunks.jsonl"), TestChunks.defaultChunks());
        Path indexDir = temp.resolve("index-bm25");
        LuceneIndexBuilder.build(chunks, indexDir, IndexFiles.cache(indexDir), null,
                LuceneIndexBuilder.Progress.silent());
        assertThrows(java.io.IOException.class, () -> VectorExporter.export(new VectorExporter.Options(
                indexDir, null, null, null, false, false, "chunks")));
    }

    @Test
    void rejectsUnknownSort() throws Exception {
        Path chunks = TestChunks.write(temp.resolve("chunks.jsonl"), TestChunks.defaultChunks());
        Path indexDir = temp.resolve("index");
        try (Embedder embedder = new HashingEmbedder(8)) {
            TestChunks.build(indexDir, chunks, embedder);
        }
        assertThrows(IllegalArgumentException.class, () -> VectorExporter.export(
                new VectorExporter.Options(indexDir, null, null, null, false, false, "size")));
    }

    @Test
    void vectorFormattingIsJsonAndStable() {
        String formatted = VectorExporter.formatVector(new float[]{1f, -0.0f, 0.1f});
        assertTrue(formatted.startsWith("1.0,-0.0,"), formatted);
        assertEquals(formatted, VectorExporter.formatVector(new float[]{1f, -0.0f, 0.1f}));
        assertFalse(formatted.contains("NaN"));
    }
}
