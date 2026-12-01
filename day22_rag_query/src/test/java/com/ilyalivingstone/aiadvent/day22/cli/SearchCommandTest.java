package com.ilyalivingstone.aiadvent.day22.cli;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.ilyalivingstone.aiadvent.day22.Day22Cli;
import com.ilyalivingstone.aiadvent.day22.testutil.SyntheticIndexFixture;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.io.ByteArrayOutputStream;
import java.io.PrintStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

/** Offline-проверки CLI search: JSON evidence, privacy, exit codes. */
class SearchCommandTest {

    private static final ObjectMapper MAPPER = new ObjectMapper();

    @TempDir
    Path tempDir;

    private SyntheticIndexFixture.Fixture fixture;

    @BeforeEach
    void setUp() throws Exception {
        fixture = SyntheticIndexFixture.create(tempDir.resolve("index"));
    }

    @Test
    void searchWritesMetadataOnlyEvidenceWithoutPrivateText() throws Exception {
        Path out = tempDir.resolve("evidence-search.json");
        Captured captured = runCli("search",
                "--index", fixture.dir().toString(),
                "--query", "fixture corpus keeps raw evidence 14 days",
                "--embedder", "hash-256",
                "--allow-fixture-index",
                "--top-k", "2",
                "--out", out.toString());

        assertEquals(0, captured.code(), captured.err());
        assertTrue(captured.out().contains("hits=2"), captured.out());
        assertFalse(captured.out().contains("keeps raw evidence"),
                "без --show-text приватный текст не печатается");

        JsonNode root = MAPPER.readTree(out.toFile());
        assertEquals(1, root.path("schema_version").asInt());
        assertEquals("search", root.path("command").asText());
        assertEquals("fixture corpus keeps raw evidence 14 days", root.path("query").asText());
        assertEquals(2, root.path("params").path("top_k").asInt());
        assertEquals(50, root.path("params").path("candidate_pool").asInt());
        assertEquals(60, root.path("params").path("rrf_k").asInt());
        assertEquals("hash-256", root.path("index").path("embedder").asText());
        assertEquals(6, root.path("index").path("chunks").asInt());

        JsonNode hits = root.path("hits");
        assertEquals(2, hits.size());
        JsonNode first = hits.get(0);
        assertEquals(1, first.path("rank").asInt());
        assertEquals("0000000000000002", first.path("chunk_id").asText());
        assertEquals("docs/fixture-guide.md", first.path("file").asText());
        assertEquals("5-7", first.path("lines").asText());
        assertFalse(first.has("text"), "JSON evidence по умолчанию без приватного текста");
        assertTrue(first.has("rrf_score"));
        assertTrue(first.has("bm25_rank"));
        assertEquals(1, first.path("bm25_rank").asInt());
    }

    @Test
    void showTextAddsPrivateTextOnlyWhenExplicitlyRequested() throws Exception {
        Path out = tempDir.resolve("evidence-search-text.json");
        Captured captured = runCli("search",
                "--index", fixture.dir().toString(),
                "--query", "fixture corpus keeps raw evidence 14 days",
                "--embedder", "hash-256",
                "--allow-fixture-index",
                "--top-k", "1",
                "--show-text",
                "--out", out.toString());

        assertEquals(0, captured.code(), captured.err());
        assertTrue(captured.out().contains("keeps raw evidence"),
                "--show-text печатает текст локально");
        JsonNode first = MAPPER.readTree(out.toFile()).path("hits").get(0);
        assertTrue(first.has("text"));
        assertTrue(first.path("text").asText().contains("14 days"));
    }

    @Test
    void bm25OnlySearchNeedsNoModel() {
        Captured captured = runCli("search",
                "--index", fixture.dir().toString(),
                "--query", "fixture",
                "--bm25-only",
                "--top-k", "2");
        assertEquals(0, captured.code(), captured.err());
        assertTrue(captured.out().contains("knn=false"), captured.out());
    }

    @Test
    void missingQueryIsArgumentError() {
        Captured captured = runCli("search", "--index", fixture.dir().toString());
        assertEquals(2, captured.code());
        assertTrue(captured.err().contains("--query"), captured.err());
    }

    @Test
    void topKLimitIsEnforced() {
        Captured captured = runCli("search",
                "--index", fixture.dir().toString(),
                "--query", "fixture",
                "--bm25-only",
                "--top-k", "21");
        assertEquals(2, captured.code());
        assertTrue(captured.err().contains("top-k"), captured.err());
    }

    @Test
    void missingIndexGivesExit3() {
        Captured captured = runCli("search",
                "--index", tempDir.resolve("absent-index").toString(),
                "--query", "fixture",
                "--bm25-only");
        assertEquals(3, captured.code());
        assertTrue(captured.err().contains("нет каталога индекса"), captured.err());
    }

    @Test
    void hashEmbedderWithoutFixtureFlagIsRejected() {
        Captured captured = runCli("search",
                "--index", fixture.dir().toString(),
                "--query", "fixture",
                "--embedder", "hash-256");
        assertEquals(2, captured.code());
        assertTrue(captured.err().contains("--allow-fixture-index"), captured.err());
    }

    @Test
    void unknownCommandAndHelp() {
        assertEquals(2, runCli("no-such-command").code());

        Captured help = runCli("search", "--help");
        assertEquals(0, help.code());
        assertTrue(help.out().contains("search —"), help.out());

        Captured general = runCli("--help");
        assertEquals(0, general.code());
        assertTrue(general.out().contains("search"), general.out());
    }

    private static Captured runCli(String... args) {
        PrintStream originalOut = System.out;
        PrintStream originalErr = System.err;
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        ByteArrayOutputStream err = new ByteArrayOutputStream();
        try {
            System.setOut(new PrintStream(out, true, StandardCharsets.UTF_8));
            System.setErr(new PrintStream(err, true, StandardCharsets.UTF_8));
            int code = Day22Cli.run(args);
            return new Captured(code,
                    out.toString(StandardCharsets.UTF_8),
                    err.toString(StandardCharsets.UTF_8));
        } finally {
            System.setOut(originalOut);
            System.setErr(originalErr);
        }
    }

    private record Captured(int code, String out, String err) {
    }
}
