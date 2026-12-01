package com.ilyalivingstone.aiadvent.day22.report;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.ilyalivingstone.aiadvent.day22.Day22Cli;
import org.junit.jupiter.api.BeforeAll;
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

/**
 * Offline end-to-end через те же CLI-команды, что вызывает {@code run.sh
 * --offline}: fixture-индекс hash-256 + fake LLM + ручной rubric.
 */
class SyntheticEndToEndTest {

    private static final ObjectMapper MAPPER = new ObjectMapper();
    private static final Path QUESTIONS = Path.of("testdata", "synthetic", "questions.synthetic.json");
    private static final Path CHUNKS = Path.of("testdata", "synthetic", "chunks.jsonl");
    private static final Path RUBRIC = Path.of("testdata", "synthetic", "rubric.json");

    @TempDir
    static Path temp;

    private static Path experimentDir;
    private static Path reportsDir;

    @BeforeAll
    static void runSyntheticExperiment() {
        experimentDir = temp.resolve("experiment");
        reportsDir = temp.resolve("reports");
        assertEquals(0, Day22Cli.run(new String[]{
                "eval",
                "--questions", QUESTIONS.toString(),
                "--fixture-chunks", CHUNKS.toString(),
                "--index-key", "fixture",
                "--embedder", "hash-256",
                "--allow-fixture-index",
                "--llm", "fake",
                "--modes", "rag,no-rag",
                "--top-k", "5",
                "--out-dir", experimentDir.toString(),
                "--experiment-id", "synthetic-e2e"
        }));
        assertEquals(0, Day22Cli.run(new String[]{
                "report",
                "--experiment", experimentDir.toString(),
                "--rubric", RUBRIC.toString(),
                "--out", reportsDir.toString(),
                "--no-cards"
        }));
    }

    @Test
    void retrievalAndAnswerAggregatesMatchFixtureRubric() throws Exception {
        JsonNode results = MAPPER.readTree(reportsDir.resolve("results.json").toFile());
        JsonNode retrieval = results.path("retrieval");
        assertEquals("3/3", retrieval.path("hit_at_5").asText());
        assertEquals("3/3", retrieval.path("coverage_at_5").asText());
        assertEquals(1, results.path("rag").path("factual_correct").asInt());
        assertEquals(1, results.path("rag").path("correct").asInt());
        assertEquals(1, results.path("rag").path("strict_correct_category").asInt());
        assertEquals(0, results.path("rag").path("correct_without_required_gold_in_prompt").asInt());
        assertEquals(0, results.path("rag").path("retrieval_miss").asInt());
        assertEquals(1, results.path("rag").path("generation_miss").asInt());
        assertEquals(1, results.path("rag").path("none").asInt());
        assertEquals("2/2", results.path("rag").path("citations_valid").asText());
        assertEquals(0, results.path("no_rag").path("correct").asInt());
        assertEquals(3, results.path("no_rag").path("none").asInt());
        assertEquals(1, results.path("comparison").path("delta_correct").asInt());
        assertEquals(1, results.path("comparison").path("rag_only").asInt());

        JsonNode rubric = MAPPER.readTree(RUBRIC.toFile());
        JsonNode expected = rubric.path("expected_summary");
        assertEquals(expected.path("retrieval_hit_at_5").asText(), retrieval.path("hit_at_5").asText());
        assertEquals(expected.path("retrieval_coverage_at_5").asText(),
                retrieval.path("coverage_at_5").asText());
        assertEquals(expected.path("rag_correct").asText(),
                results.path("rag").path("correct").asInt() + "/3");
        assertEquals(expected.path("rag_generation_miss").asText(),
                results.path("rag").path("generation_miss").asInt() + "/3");
        assertEquals(expected.path("rag_none").asText(),
                results.path("rag").path("none").asInt() + "/3");
    }

    @Test
    void everyVerdictGetsExactlyOneCategory() throws Exception {
        JsonNode results = MAPPER.readTree(reportsDir.resolve("results.json").toFile());
        JsonNode rag = results.path("rag");
        int total = rag.path("correct_category").asInt() + rag.path("retrieval_miss").asInt()
                + rag.path("generation_miss").asInt() + rag.path("none").asInt();
        assertEquals(3, total);
        assertEquals(0, rag.path("factual_correct").asInt()
                - rag.path("correct_category").asInt());
        JsonNode noRag = results.path("no_rag");
        assertEquals(3, noRag.path("correct_category").asInt()
                + noRag.path("generation_miss").asInt() + noRag.path("none").asInt());
        assertEquals(rag.path("factual_correct").asInt(),
                rag.path("correct").asInt());
    }

    @Test
    void promptEvidenceExposesRequiredGoldCarriedIntoPrompt() throws Exception {
        JsonNode results = MAPPER.readTree(reportsDir.resolve("results.json").toFile());
        JsonNode retrieval = results.path("retrieval");
        assertEquals("3/3", retrieval.path("prompt_evidence_at_5").asText());
        assertEquals(0, retrieval.path("prompt_evidence_missing").size());
        for (String qid : List.of("s01", "s02", "s03")) {
            JsonNode q = retrieval.path("questions").path(qid);
            assertTrue(q.path("prompt_blocks").asInt() > 0, qid);
            assertTrue(q.path("all_required_in_prompt").asBoolean(), qid);
            assertEquals(1, q.path("required_in_prompt").size(), qid);
            assertEquals(1, q.path("gold_in_prompt").size(), qid);
            assertEquals(0, q.path("required_missing_from_prompt").size(), qid);
        }
        assertTrue(results.path("rag").path("citations_reparsed_from_answer").asBoolean());
        assertEquals(0, results.path("rag").path("stored_citations_mismatch").size());
    }

    @Test
    void summarySeparatesRagAndNoRagGenerationMiss() throws Exception {
        String summary = Files.readString(reportsDir.resolve("summary.md"), StandardCharsets.UTF_8);
        assertTrue(summary.contains("### generation_miss (RAG)"));
        assertTrue(summary.contains("### generation_miss (no-RAG)"));
        assertTrue(summary.contains("factual_correct"));
        assertTrue(summary.contains("strict correct_category"));
        assertTrue(summary.contains("correct_without_required_gold_in_prompt"));
        assertFalse(summary.contains("correct_without_evidence"));
    }

    @Test
    void reportIsDeterministic() throws Exception {
        Path second = temp.resolve("reports-2");
        assertEquals(0, Day22Cli.run(new String[]{
                "report", "--experiment", experimentDir.toString(),
                "--rubric", RUBRIC.toString(), "--out", second.toString(), "--no-cards"
        }));
        for (String file : new String[]{"results.json", "summary.md", "manual_review.md"}) {
            assertEquals(Files.readString(reportsDir.resolve(file), StandardCharsets.UTF_8),
                    Files.readString(second.resolve(file), StandardCharsets.UTF_8),
                    "отчёт должен быть детерминирован: " + file);
        }
    }

    @Test
    void resumeDoesNotRepeatPaidAnswers() throws Exception {
        assertEquals(0, Day22Cli.run(new String[]{
                "eval",
                "--questions", QUESTIONS.toString(),
                "--fixture-chunks", CHUNKS.toString(),
                "--index-key", "fixture",
                "--embedder", "hash-256",
                "--allow-fixture-index",
                "--llm", "fake",
                "--modes", "rag,no-rag",
                "--top-k", "5",
                "--out-dir", experimentDir.toString(),
                "--experiment-id", "synthetic-e2e",
                "--resume"
        }));
        JsonNode manifest = MAPPER.readTree(experimentDir.resolve("experiment.json").toFile());
        assertEquals(0, manifest.path("answers").path("written").asInt());
        assertEquals(6, manifest.path("answers").path("reused").asInt());
        assertEquals(0, manifest.path("answers").path("errors").asInt());
    }

    @Test
    void reportsContainNoPrivateAnswerOrChunkText() throws Exception {
        for (String file : new String[]{"results.json", "summary.md", "manual_review.md"}) {
            String text = Files.readString(reportsDir.resolve(file), StandardCharsets.UTF_8);
            assertFalse(text.contains("Не знаю."), file + " не должен содержать ответ модели");
            assertFalse(text.contains("top-3"), file + " не должен содержать ответ модели");
            assertFalse(text.contains("Fixture corpus хранит"), file + " не должен содержать ответ модели");
            assertFalse(text.contains("Synthetic fixture guide"), file + " не должен содержать текст чанка");
            assertFalse(text.contains(temp.toString()), file + " не должен содержать абсолютный путь");
            assertFalse(text.toLowerCase().contains("sk-"), file + " не должен содержать секреты");
        }
    }

    @Test
    void rejectsRetrievalMissWhenGoldWasCovered() throws Exception {
        Path invalid = temp.resolve("rubric-invalid-retrieval.json");
        writeMutatedRubric(invalid, "s01", "rag", node -> node.put("error_category", "retrieval_miss"));
        IOException error = assertThrows(IOException.class, () -> ReportBuilder.build(
                new ReportBuilder.Inputs(experimentDir, null, invalid, temp.resolve("invalid-out-1"))));
        assertTrue(error.getMessage().contains("retrieval_miss при coverage@5=1"));
    }

    @Test
    void rejectsGenerationMissWithoutCoverage() throws Exception {
        Path brokenExperiment = temp.resolve("experiment-without-evidence");
        copyTree(experimentDir, brokenExperiment);
        Path retrieval = brokenExperiment.resolve("retrieval").resolve("s02.json");
        ObjectNode root = (ObjectNode) MAPPER.readTree(retrieval.toFile());
        root.putArray("hits");
        Files.writeString(retrieval, MAPPER.writerWithDefaultPrettyPrinter().writeValueAsString(root),
                StandardCharsets.UTF_8);
        IOException error = assertThrows(IOException.class, () -> ReportBuilder.build(
                new ReportBuilder.Inputs(brokenExperiment, null, RUBRIC, temp.resolve("invalid-out-2"))));
        assertTrue(error.getMessage().contains("generation_miss требует coverage@5=1"),
                error.getMessage());
    }

    private static void copyTree(Path source, Path target) throws IOException {
        try (var paths = Files.walk(source)) {
            for (Path path : paths.toList()) {
                Path destination = target.resolve(source.relativize(path).toString());
                if (Files.isDirectory(path)) {
                    Files.createDirectories(destination);
                } else {
                    Files.createDirectories(destination.getParent());
                    Files.copy(path, destination, java.nio.file.StandardCopyOption.REPLACE_EXISTING);
                }
            }
        }
    }

    @Test
    void rejectsCorrectWithoutRequiredGoldFlagWhenAllRequiredInPrompt() throws Exception {
        Path invalid = temp.resolve("rubric-invalid-flag.json");
        writeMutatedRubric(invalid, "s01", "rag",
                node -> node.put("correct_without_required_gold_in_prompt", true));
        IOException error = assertThrows(IOException.class, () -> ReportBuilder.build(
                new ReportBuilder.Inputs(experimentDir, null, invalid, temp.resolve("invalid-out-flag"))));
        assertTrue(error.getMessage().contains("correct_without_required_gold_in_prompt"), error.getMessage());
    }

    @Test
    void reparseCitationsFromAnswerAndRejectStaleRubric() throws Exception {
        Path brokenExperiment = temp.resolve("experiment-with-stale-citations");
        copyTree(experimentDir, brokenExperiment);
        Path answer = brokenExperiment.resolve("answers").resolve("s01-rag.json");
        ObjectNode root = (ObjectNode) MAPPER.readTree(answer.toFile());
        root.put("answer", "Ответ с невалидной ссылкой [7].");
        Files.writeString(answer, MAPPER.writerWithDefaultPrettyPrinter().writeValueAsString(root),
                StandardCharsets.UTF_8);
        IOException error = assertThrows(IOException.class, () -> ReportBuilder.build(
                new ReportBuilder.Inputs(brokenExperiment, null, RUBRIC,
                        temp.resolve("invalid-out-citations"))));
        assertTrue(error.getMessage().contains("citations_valid"), error.getMessage());
    }

    @Test
    void rejectsCorrectRagWithInvalidCitations() throws Exception {
        Path invalid = temp.resolve("rubric-invalid-citations.json");
        writeMutatedRubric(invalid, "s01", "rag", node -> node.put("citations_valid", false));
        IOException error = assertThrows(IOException.class, () -> ReportBuilder.build(
                new ReportBuilder.Inputs(experimentDir, null, invalid, temp.resolve("invalid-out-3"))));
        assertTrue(error.getMessage().contains("citations_valid"), error.getMessage());
    }

    private static void writeMutatedRubric(Path file, String questionId, String mode,
                                           java.util.function.Consumer<ObjectNode> mutation)
            throws IOException {
        ObjectNode root = (ObjectNode) MAPPER.readTree(RUBRIC.toFile());
        ArrayNode answers = (ArrayNode) root.path("answers");
        boolean changed = false;
        for (JsonNode node : answers) {
            if (questionId.equals(node.path("question_id").asText())
                    && mode.equals(node.path("mode").asText())) {
                mutation.accept((ObjectNode) node);
                changed = true;
            }
        }
        assertTrue(changed, "не найден вердикт для мутации: " + questionId + ":" + mode);
        Files.writeString(file, MAPPER.writerWithDefaultPrettyPrinter().writeValueAsString(root),
                StandardCharsets.UTF_8);
    }

}
