package com.ilyalivingstone.aiadvent.day21.index;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.ilyalivingstone.aiadvent.day21.embed.Embedder;
import com.ilyalivingstone.aiadvent.day21.embed.HashingEmbedder;
import com.ilyalivingstone.aiadvent.day21.io.JsonlReader;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

class VerifyIndexTest {

    private static final ObjectMapper MAPPER = new ObjectMapper();

    @TempDir
    Path temp;

    private Path buildIndex() throws Exception {
        Path chunks = TestChunks.write(temp.resolve("chunks.jsonl"), TestChunks.defaultChunks());
        Path indexDir = temp.resolve("index");
        try (Embedder embedder = new HashingEmbedder(64)) {
            TestChunks.build(indexDir, chunks, embedder);
        }
        return indexDir;
    }

    @Test
    void verifiesFreshIndexWithoutExport() throws Exception {
        Path indexDir = buildIndex();
        IndexVerifier.Report report = IndexVerifier.verify(indexDir, null, false);
        assertTrue(report.ok(), report.failures().toString());
        assertEquals(3, report.documents());
        assertEquals(3, report.chunks());
        assertEquals(64, report.dim());
        assertEquals(0, report.vectorsJsonlRecords());
        assertFalse(report.warnings().isEmpty());
        assertTrue(report.checks().stream().anyMatch(check ->
                check.name().equals("docs.mandatoryStoredFields") && check.passed()));
        assertTrue(report.checks().stream().anyMatch(check ->
                check.name().equals("cache.vectorsMatchLucene") && check.passed()));
        assertTrue(report.checks().stream().anyMatch(check ->
                check.name().equals("search.knn") && check.passed()));
    }

    @Test
    void verifiesExportedVectors() throws Exception {
        Path indexDir = buildIndex();
        VectorExporter.export(new VectorExporter.Options(indexDir, null, null, null, true, false, "chunks"));
        IndexVerifier.Report report = IndexVerifier.verify(indexDir, null, true);
        assertTrue(report.ok(), report.failures().toString());
        assertEquals(3, report.vectorsJsonlRecords());
        assertTrue(report.checks().stream().anyMatch(check ->
                check.name().equals("export.vectorsJsonl") && check.passed()));
    }

    @Test
    void missingVectorsJsonlFailsOnlyWhenRequired() throws Exception {
        Path indexDir = buildIndex();
        IndexVerifier.Report without = IndexVerifier.verify(indexDir, null, false);
        assertTrue(without.ok());
        IndexVerifier.Report required = IndexVerifier.verify(indexDir, null, true);
        assertFalse(required.ok());
        assertTrue(required.failures().stream().anyMatch(failure -> failure.contains("vectors.jsonl")),
                required.failures().toString());
    }

    @Test
    void tamperedMetaIsDetected() throws Exception {
        Path indexDir = buildIndex();
        Path metaFile = IndexFiles.meta(indexDir);
        ObjectNode meta = (ObjectNode) MAPPER.readTree(metaFile.toFile());
        meta.put("indexedDocuments", 999);
        MAPPER.writerWithDefaultPrettyPrinter().writeValue(metaFile.toFile(), meta);

        IndexVerifier.Report report = IndexVerifier.verify(indexDir, null, false);
        assertFalse(report.ok());
        assertTrue(report.failures().stream().anyMatch(failure -> failure.startsWith("meta.indexedDocuments")),
                report.failures().toString());
    }

    @Test
    void tamperedChunksShaIsDetected() throws Exception {
        Path indexDir = buildIndex();
        Path metaFile = IndexFiles.meta(indexDir);
        ObjectNode meta = (ObjectNode) MAPPER.readTree(metaFile.toFile());
        meta.put("chunksSha256", "0".repeat(64));
        MAPPER.writerWithDefaultPrettyPrinter().writeValue(metaFile.toFile(), meta);

        IndexVerifier.Report report = IndexVerifier.verify(indexDir, null, false);
        assertFalse(report.ok());
        assertTrue(report.failures().stream().anyMatch(failure -> failure.startsWith("chunks.sha256")),
                report.failures().toString());
    }

    @Test
    void corruptCacheIsDetected() throws Exception {
        Path indexDir = buildIndex();
        Files.writeString(IndexFiles.cache(indexDir), "definitely not SUF1", StandardCharsets.UTF_8);
        IndexVerifier.Report report = IndexVerifier.verify(indexDir, null, false);
        assertFalse(report.ok());
        assertTrue(report.failures().stream().anyMatch(failure -> failure.startsWith("cache.present")),
                report.failures().toString());
    }

    @Test
    void tamperedVectorsJsonlIsDetected() throws Exception {
        Path indexDir = buildIndex();
        VectorExporter.export(new VectorExporter.Options(indexDir, null, null, null, true, false, "chunks"));
        Path vectors = IndexFiles.vectors(indexDir);
        List<JsonNode> rows = JsonlReader.readObjects(vectors);
        ArrayNode vector = (ArrayNode) rows.getFirst().get("vector");
        vector.set(0, MAPPER.getNodeFactory().numberNode(999.0));
        StringBuilder text = new StringBuilder();
        for (JsonNode row : rows) {
            text.append(MAPPER.writeValueAsString(row)).append('\n');
        }
        Files.writeString(vectors, text.toString(), StandardCharsets.UTF_8);

        IndexVerifier.Report report = IndexVerifier.verify(indexDir, null, true);
        assertFalse(report.ok());
        assertTrue(report.failures().stream().anyMatch(failure -> failure.startsWith("export.vectorsJsonl")),
                report.failures().toString());
    }

    @Test
    void missingChunksCopyIsAnError() throws Exception {
        Path indexDir = buildIndex();
        Files.delete(IndexFiles.chunksCopy(indexDir));
        assertThrows(ChunkJsonlReader.ChunkFormatException.class,
                () -> IndexVerifier.verify(indexDir, null, false));
    }

    @Test
    void bm25OnlyIndexFailsVerification() throws Exception {
        Path chunks = TestChunks.write(temp.resolve("chunks-bm25.jsonl"), TestChunks.defaultChunks());
        Path indexDir = temp.resolve("index-bm25");
        LuceneIndexBuilder.build(chunks, indexDir, IndexFiles.cache(indexDir), null,
                LuceneIndexBuilder.Progress.silent());
        IndexVerifier.Report report = IndexVerifier.verify(indexDir, null, false);
        assertFalse(report.ok());
        assertTrue(report.failures().stream().anyMatch(failure -> failure.startsWith("meta.dim")),
                report.failures().toString());
        assertTrue(report.failures().stream().anyMatch(failure -> failure.startsWith("lucene.vectors")),
                report.failures().toString());
    }

    @Test
    void reportIsWrittenAsJson() throws Exception {
        Path indexDir = buildIndex();
        IndexVerifier.Report report = IndexVerifier.verify(indexDir, null, false);
        Path reportFile = temp.resolve("verify-report.json");
        IndexVerifier.writeReport(report, reportFile);
        JsonNode node = MAPPER.readTree(reportFile.toFile());
        assertTrue(node.path("ok").asBoolean());
        assertEquals(3, node.path("documents").asInt());
        assertTrue(node.path("checks").isArray());
        assertFalse(node.path("checks").isEmpty());
    }

    @Test
    void unreadableIndexIsAnError() {
        assertThrows(IOException.class,
                () -> IndexVerifier.verify(temp.resolve("absent"), null, false));
    }
}
