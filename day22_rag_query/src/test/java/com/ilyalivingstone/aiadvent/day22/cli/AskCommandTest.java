package com.ilyalivingstone.aiadvent.day22.cli;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.ilyalivingstone.aiadvent.day22.Day22Cli;
import com.ilyalivingstone.aiadvent.day22.llm.PromptBuilder;
import com.ilyalivingstone.aiadvent.day22.testutil.SyntheticIndexFixture;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.io.ByteArrayOutputStream;
import java.io.PrintStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

/** Offline end-to-end checks for {@code ask} with the synthetic index and fake LLM. */
class AskCommandTest {

    private static final ObjectMapper MAPPER = new ObjectMapper();
    private static final String FIXTURE = "testdata/synthetic/llm/responses.jsonl";
    private static final String QUESTION = "How long does the fixture corpus keep raw evidence?";

    @TempDir
    Path tempDir;

    private SyntheticIndexFixture.Fixture fixture;

    @BeforeEach
    void setUp() throws Exception {
        fixture = SyntheticIndexFixture.create(tempDir.resolve("index"));
    }

    @Test
    void ragAskUsesFakeLlmAndWritesRawEvidence() throws Exception {
        Path out = tempDir.resolve("ask-rag.json");
        Captured captured = runCli("ask",
                "--index", fixture.dir().toString(),
                "--mode", "rag",
                "--question", QUESTION,
                "--question-id", "s01",
                "--top-k", "2",
                "--embedder", "hash-256",
                "--allow-fixture-index",
                "--llm", "fake",
                "--fake-responses", FIXTURE,
                "--out", out.toString());

        assertEquals(0, captured.code(), captured.err());
        assertTrue(captured.out().contains("mode=rag"), captured.out());
        assertTrue(captured.out().contains("llm=fake"), captured.out());
        assertTrue(captured.out().contains("prompt_sha256="), captured.out());
        assertTrue(captured.out().contains("answer:"), captured.out());
        assertFalse(captured.err().contains("sk-"), captured.err());

        JsonNode evidence = MAPPER.readTree(out.toFile());
        assertEquals("ask", evidence.path("command").asText());
        assertEquals("rag", evidence.path("mode").asText());
        assertEquals("s01", evidence.path("question_id").asText());
        assertEquals("fake", evidence.path("llm").asText());
        assertEquals(2, evidence.path("top_k").asInt());
        assertEquals(64, evidence.path("prompt_sha256").asText().length());
        assertEquals(2, evidence.path("retrieved_ids").size());
        assertFalse(evidence.path("retrieved").get(0).has("text"));
        assertTrue(evidence.path("user_prompt").asText().contains("Контекст (нумерованные фрагменты):"));
        assertTrue(evidence.path("user_prompt").asText().contains("chunk_id="));
        assertFalse(evidence.path("user_prompt").asText().contains("expected_answer"));
        assertEquals("Fixture corpus хранит raw evidence 14 дней; агрегированные отчёты не содержат исходного текста [1].",
                evidence.path("answer").asText());
        assertEquals(1, evidence.path("citations").get(0).asInt());
        assertEquals("stop", evidence.path("finish_reason").asText());
        assertFalse(evidence.has("api_key"));
        assertFalse(evidence.toString().contains("Authorization"));
    }

    @Test
    void noRagAskNeedsNoIndexModelOrEmbedder() throws Exception {
        Path out = tempDir.resolve("ask-no-rag.json");
        Captured captured = runCli("ask",
                "--mode", "no-rag",
                "--question", QUESTION,
                "--question-id", "s01",
                "--llm", "fake",
                "--fake-responses", FIXTURE,
                "--out", out.toString());

        assertEquals(0, captured.code(), captured.err());
        assertTrue(captured.out().contains("mode=no-rag"), captured.out());
        assertTrue(captured.out().contains("index=none"), captured.out());

        JsonNode evidence = MAPPER.readTree(out.toFile());
        assertEquals("no-rag", evidence.path("mode").asText());
        assertEquals("none", evidence.path("index").asText());
        assertEquals(QUESTION, evidence.path("user_prompt").asText());
        assertEquals(PromptBuilder.SYSTEM_NO_RAG, evidence.path("system_prompt").asText());
        assertEquals(0, evidence.path("retrieved_ids").size());
        assertEquals("Не знаю.", evidence.path("answer").asText());
        assertEquals(0, evidence.path("citations").size());
    }

    @Test
    void noRagIgnoresAnExplicitIndexAndNeverEmbedsContext() throws Exception {
        Path out = tempDir.resolve("ask-no-rag-index.json");
        Captured captured = runCli("ask",
                "--index", fixture.dir().toString(),
                "--mode", "no-rag",
                "--question", QUESTION,
                "--question-id", "s01",
                "--embedder", "hash-256",
                "--allow-fixture-index",
                "--llm", "fake",
                "--fake-responses", FIXTURE,
                "--out", out.toString());

        assertEquals(0, captured.code(), captured.err());
        JsonNode evidence = MAPPER.readTree(out.toFile());
        assertEquals(QUESTION, evidence.path("user_prompt").asText());
        assertEquals(0, evidence.path("retrieved_ids").size());
    }

    @Test
    void ragAskWithHashEmbedderRequiresFixtureFlag() {
        Captured captured = runCli("ask",
                "--index", fixture.dir().toString(),
                "--mode", "rag",
                "--question", QUESTION,
                "--embedder", "hash-256",
                "--llm", "fake",
                "--fake-responses", FIXTURE);

        assertEquals(2, captured.code());
        assertTrue(captured.err().contains("--allow-fixture-index"), captured.err());
    }

    @Test
    void missingIndexForRagGivesExit3() {
        Captured captured = runCli("ask",
                "--index", tempDir.resolve("absent").toString(),
                "--mode", "rag",
                "--question", QUESTION,
                "--llm", "fake",
                "--fake-responses", FIXTURE);

        assertEquals(3, captured.code());
        assertTrue(captured.err().contains("нет каталога индекса"), captured.err());
    }

    @Test
    void missingFakeResponseIsADataErrorAndWritesSafeErrorEvidence() throws Exception {
        Path out = tempDir.resolve("ask-error.json");
        Captured captured = runCli("ask",
                "--mode", "no-rag",
                "--question", QUESTION,
                "--question-id", "q99",
                "--llm", "fake",
                "--fake-responses", FIXTURE,
                "--out", out.toString());

        assertEquals(5, captured.code(), captured.err());
        assertTrue(captured.err().contains("no no-rag response"), captured.err());
        JsonNode evidence = MAPPER.readTree(out.toFile());
        assertEquals("RESPONSE", evidence.path("error").path("kind").asText());
        assertEquals(0, evidence.path("error").path("status").asInt());
        assertFalse(evidence.has("user_prompt"));
        assertFalse(evidence.has("answer"));
    }

    @Test
    void rawEvidenceOutsideGitIgnoredDataIsRejected() {
        Path forbidden = Path.of("ask-private-evidence.json").toAbsolutePath();
        try {
            Captured captured = runCli("ask",
                    "--mode", "no-rag",
                    "--question", QUESTION,
                    "--question-id", "s01",
                    "--llm", "fake",
                    "--fake-responses", FIXTURE,
                    "--out", forbidden.toString());

            assertEquals(2, captured.code());
            assertTrue(captured.err().contains("data/"), captured.err());
            assertFalse(Files.exists(forbidden));
        } finally {
            try {
                Files.deleteIfExists(forbidden);
            } catch (Exception ignored) {
                // best-effort cleanup if a bug ever creates it
            }
        }
    }

    @Test
    void rawEvidencePathGuardAllowsOnlyGitIgnoredLocations() {
        AskCommand.requireRawEvidencePath(Path.of("data/raw/ask.json"));
        AskCommand.requireRawEvidencePath(Path.of("data/ask.json"));
        AskCommand.requireRawEvidencePath(Path.of("reports/raw/ask.json"));
        AskCommand.requireRawEvidencePath(Path.of("reports/2026-12-01/raw/ask.json"));
        AskCommand.requireRawEvidencePath(Path.of("reports/ask.raw.json"));
        AskCommand.requireRawEvidencePath(Path.of("reports/ask.raw.jsonl"));

        assertThrows(CliException.class, () -> AskCommand.requireRawEvidencePath(Path.of("ask.json")));
        assertThrows(CliException.class, () -> AskCommand.requireRawEvidencePath(Path.of("reports/ask.json")));
        assertThrows(CliException.class, () -> AskCommand.requireRawEvidencePath(Path.of("docs/ask.json")));
    }

    @Test
    void argumentErrorsAndHelp() {
        assertEquals(2, runCli("ask", "--question", QUESTION, "--llm", "fake").code());
        assertEquals(2, runCli("ask", "--mode", "rag", "--llm", "fake").code());
        assertEquals(2, runCli("ask", "--mode", "both", "--question", QUESTION,
                "--llm", "fake").code());
        assertEquals(2, runCli("ask", "--mode", "no-rag", "--question", QUESTION,
                "--llm", "bogus").code());
        assertEquals(2, runCli("ask", "--mode", "no-rag", "--question", QUESTION,
                "--llm", "fake", "--top-k", "0").code());

        Captured help = runCli("ask", "--help");
        assertEquals(0, help.code());
        assertTrue(help.out().contains("ask —"), help.out());
        assertTrue(help.out().contains("--mode rag|no-rag"), help.out());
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
            return new Captured(code, out.toString(StandardCharsets.UTF_8), err.toString(StandardCharsets.UTF_8));
        } finally {
            System.setOut(originalOut);
            System.setErr(originalErr);
        }
    }

    private record Captured(int code, String out, String err) {
    }
}
