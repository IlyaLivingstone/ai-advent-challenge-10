package com.ilyalivingstone.aiadvent.day22.report;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.ilyalivingstone.aiadvent.day22.Day22Cli;
import com.ilyalivingstone.aiadvent.day22.cli.ExitCodes;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.PrintStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

/**
 * Synthetic-fixture проверки карточек: exact labels/order, mapping
 * correct/partial/incorrect/none, hit=coverage, счётчики ИТОГО, чтение
 * raw answers, {@code report --no-cards}, review.md path safety.
 *
 * <p>Fixture полностью синтетический и лежит в {@link TempDir}: тест не
 * читает live/private evidence и не пишет в {@code reports/} проекта.</p>
 */
class QuestionCardsRendererTest {

    private static final ObjectMapper MAPPER = new ObjectMapper();
    private static final String C1 = "0000000000000001";
    private static final String C2 = "0000000000000002";
    private static final String C3 = "0000000000000003";
    private static final String C4 = "0000000000000004";
    private static final String EXTRA = "00000000000000ff";

    @TempDir
    static Path temp;

    private static Path experimentDir;
    private static Path questionsFile;
    private static Path rubricFile;
    private static ReviewData.Review review;

    @BeforeAll
    static void buildSyntheticFixture() throws Exception {
        Path root = temp.resolve("review-fixture");
        experimentDir = root.resolve("experiment");
        Files.createDirectories(experimentDir.resolve("answers"));
        Files.createDirectories(experimentDir.resolve("retrieval"));
        questionsFile = root.resolve("questions.json");
        rubricFile = root.resolve("rubric.json");
        writeJson(questionsFile, questionsJson());
        writeJson(rubricFile, rubricJson());
        writeJson(experimentDir.resolve("experiment.json"), experimentJson());
        writeAnswers(experimentDir.resolve("answers"));
        writeRetrieval(experimentDir.resolve("retrieval"));
        review = ReviewData.load(experimentDir, questionsFile, rubricFile);
    }

    @Test
    void rendersExactCardsInRequiredOrder() {
        String expected = """
                ВОПРОС: Q1?
                ОЖИДАНИЕ: E1
                В КАКОМ ДОКУМЕНТЕ ФАКТИЧЕСКИ: docs/a.md, docs/b.md (docs/a.md:3-4)
                ОТВЕТ БЕЗ RAG: NO-RAG answer one
                ОТВЕТ С RAG: RAG answer one
                ОЦЕНКА (верно/неверно): RAG — верно; без RAG — неверно
                ПОПАЛ НУЖНЫЙ ЧАНК В ВЫДАЧУ (да/нет): да

                ВОПРОС: Q2?
                ОЖИДАНИЕ: E2
                В КАКОМ ДОКУМЕНТЕ ФАКТИЧЕСКИ: docs/c.md (docs/c.md:5-6)
                ОТВЕТ БЕЗ RAG: NO-RAG answer two
                ОТВЕТ С RAG: RAG answer two
                ОЦЕНКА (верно/неверно): RAG — неверно; без RAG — неверно
                ПОПАЛ НУЖНЫЙ ЧАНК В ВЫДАЧУ (да/нет): да

                ВОПРОС: Q3?
                ОЖИДАНИЕ: E3
                В КАКОМ ДОКУМЕНТЕ ФАКТИЧЕСКИ: docs/e.md (docs/e.md:7-8)
                ОТВЕТ БЕЗ RAG: NO-RAG answer three
                ОТВЕТ С RAG: RAG answer three
                ОЦЕНКА (верно/неверно): RAG — неверно; без RAG — неверно
                ПОПАЛ НУЖНЫЙ ЧАНК В ВЫДАЧУ (да/нет): нет

                ИТОГО:
                    ВОПРОСОВ: 3
                    ОТВЕТИЛ ВЕРНО С RAG: 1/3
                    ОТВЕТИЛ ВЕРНО БЕЗ RAG: 0/3
                    НЕ НАШЁЛСЯ ЧАНК: 1
                    НЕ НАШЛИ НУЖНЫЙ КУСОК: 1
                    НАШЛИ, НО ОТВЕТИЛИ НЕ ВЕРНО: 1
                """;
        assertEquals(expected.stripTrailing(), QuestionCardsRenderer.render(review));
    }

    @Test
    void mapsCorrectPartialIncorrectNoneToVerdicts() {
        Map<String, ReviewData.Card> byId = byQuestion();
        // correct -> верно, partial/incorrect/none -> неверно.
        assertTrue(byId.get("q01").ragCorrect());
        assertFalse(byId.get("q02").ragCorrect());
        assertFalse(byId.get("q03").ragCorrect());
        assertFalse(byId.get("q01").noRagCorrect());
        assertFalse(byId.get("q02").noRagCorrect());
        assertFalse(byId.get("q03").noRagCorrect());
    }

    @Test
    void hitComesFromRequiredCoverageInTopK() {
        Map<String, ReviewData.Card> byId = byQuestion();
        assertTrue(byId.get("q01").requiredChunkInTopK());
        // q02 требует два чанка, оба в top-k.
        assertTrue(byId.get("q02").requiredChunkInTopK());
        // q03: required chunk отсутствует в top-k -> coverage@5=0.
        assertFalse(byId.get("q03").requiredChunkInTopK());
    }

    @Test
    void summaryCountsAreDerivedFromRubricAndRetrieval() {
        ReviewData.Summary summary = review.summary();
        assertEquals(3, summary.questions());
        assertEquals(1, summary.ragCorrect());
        assertEquals(0, summary.noRagCorrect());
        assertEquals(1, summary.retrievalMiss());
        assertEquals(1, summary.generationMiss());
    }

    @Test
    void readsQuestionExpectationDocumentAndFullAnswersFromEvidence() {
        ReviewData.Card card = review.cards().get(0);
        assertEquals("q01", card.questionId());
        assertEquals("Q1?", card.question());
        assertEquals("E1", card.expectedAnswer());
        assertEquals(List.of("docs/a.md", "docs/b.md"), card.answerDocuments());
        assertEquals("docs/a.md:3-4", card.locator());
        assertEquals("NO-RAG answer one", card.noRagAnswer());
        assertEquals("RAG answer one", card.ragAnswer());
    }

    @Test
    void reportPrintsCardsAndWritesReviewFile() throws Exception {
        Path out = temp.resolve("reports-with-cards");
        Path cardsOut = out.resolve("review.md");
        Captured captured = runCli(
                "report", "--experiment", experimentDir.toString(),
                "--rubric", rubricFile.toString(),
                "--questions", questionsFile.toString(),
                "--out", out.toString(),
                "--cards-out", cardsOut.toString());
        assertEquals(ExitCodes.SUCCESS, captured.code, captured.output() + captured.error());
        String cards = QuestionCardsRenderer.render(review);
        assertTrue(captured.stdout.contains("review: review.md"), captured.stdout);
        assertTrue(captured.stdout.stripTrailing().endsWith(cards.stripTrailing()), captured.stdout);
        assertEquals(cards + "\n", Files.readString(cardsOut, StandardCharsets.UTF_8));
        // Первые три поля печатаются полностью, до ответов.
        assertTrue(captured.stdout.contains("ВОПРОС: Q1?"));
        assertTrue(captured.stdout.contains("ОЖИДАНИЕ: E1"));
        assertTrue(captured.stdout.contains(
                "В КАКОМ ДОКУМЕНТЕ ФАКТИЧЕСКИ: docs/a.md, docs/b.md (docs/a.md:3-4)"));
        // Путь выводится относительно, без абсолютного TempDir.
        assertFalse(captured.stdout.contains(temp.toString()), captured.stdout);
    }

    @Test
    void noCardsPrintsNoCardsAndWritesNoReviewFile() throws Exception {
        Path out = temp.resolve("reports-no-cards");
        Captured captured = runCli(
                "report", "--experiment", experimentDir.toString(),
                "--rubric", rubricFile.toString(),
                "--questions", questionsFile.toString(),
                "--out", out.toString(),
                "--no-cards");
        assertEquals(ExitCodes.SUCCESS, captured.code, captured.output() + captured.error());
        assertFalse(captured.stdout.contains("ВОПРОС:"), captured.stdout);
        assertFalse(captured.stdout.contains("ИТОГО:"));
        assertTrue(captured.stdout.contains("review: skipped (--no-cards)"));
        assertFalse(Files.exists(out.resolve("review.md")));
        assertTrue(Files.exists(out.resolve("results.json")));
        assertTrue(Files.exists(out.resolve("summary.md")));
        assertTrue(Files.exists(out.resolve("manual_review.md")));
    }

    @Test
    void cardsOutCannotOverwriteAuditInputsOrEvidence() throws Exception {
        String rubricBefore = Files.readString(rubricFile, StandardCharsets.UTF_8);
        Captured rubricTarget = runCli(
                "report", "--experiment", experimentDir.toString(),
                "--rubric", rubricFile.toString(),
                "--questions", questionsFile.toString(),
                "--out", temp.resolve("reports-guard").toString(),
                "--cards-out", rubricFile.toString());
        assertEquals(ExitCodes.DATA, rubricTarget.code);
        assertTrue(rubricTarget.stderr.contains("audit-файл"), rubricTarget.stderr);
        assertEquals(rubricBefore, Files.readString(rubricFile, StandardCharsets.UTF_8));

        Path evidenceTarget = experimentDir.resolve("answers").resolve("review.md");
        Captured evidence = runCli(
                "report", "--experiment", experimentDir.toString(),
                "--rubric", rubricFile.toString(),
                "--questions", questionsFile.toString(),
                "--out", temp.resolve("reports-guard-2").toString(),
                "--cards-out", evidenceTarget.toString());
        assertEquals(ExitCodes.DATA, evidence.code);
        assertTrue(evidence.stderr.contains("evidence"), evidence.stderr);
        assertFalse(Files.exists(evidenceTarget));
    }

    @Test
    void reviewMarkdownStaysGitIgnored() throws Exception {
        List<String> lines = Files.readAllLines(Path.of(".gitignore"), StandardCharsets.UTF_8);
        assertTrue(lines.stream().anyMatch(line -> line.strip().equals("/reports/review.md")),
                "reports/review.md should be git-ignored");
        assertTrue(lines.stream().anyMatch(line -> line.strip().equals("/reports/**/review.md")),
                "nested review.md should be git-ignored");
    }

    @Test
    void defaultCardsOutIsReviewMarkdownInOutDir() {
        assertEquals(Path.of("reports", "review.md"),
                QuestionCardsRenderer.defaultCardsOut(Path.of("reports")));
    }

    @Test
    void writeRefusesDirectoryTarget() throws Exception {
        Path directory = temp.resolve("cards-dir");
        Files.createDirectories(directory);
        assertThrows(IOException.class, () -> QuestionCardsRenderer.write(directory, "x"));
    }

    private static Map<String, ReviewData.Card> byQuestion() {
        Map<String, ReviewData.Card> byId = new LinkedHashMap<>();
        review.cards().forEach(card -> byId.put(card.questionId(), card));
        return byId;
    }

    private static ObjectNode questionsJson() {
        ObjectNode root = MAPPER.createObjectNode();
        root.put("schema_version", 1);
        root.put("id", "review-fixture");
        root.put("synthetic", true);
        root.put("default_index", "s1");
        ObjectNode corpus = root.putObject("corpus");
        corpus.put("name", "review-fixture");
        corpus.put("chunk_path_base", "docs");
        ArrayNode questions = root.putArray("questions");
        question(questions, "q01", "Q1?", "E1",
                List.of("docs/a.md", "docs/b.md"), "docs/a.md", 3, 4,
                List.of(C1, C2), List.of(C1));
        question(questions, "q02", "Q2?", "E2",
                List.of("docs/c.md"), "docs/c.md", 5, 6,
                List.of(C2, C3), List.of(C2, C3));
        question(questions, "q03", "Q3?", "E3",
                List.of("docs/e.md"), "docs/e.md", 7, 8,
                List.of(C4), List.of(C4));
        return root;
    }

    private static void question(ArrayNode questions, String id, String question, String expected,
                                 List<String> documents, String locatorPath, int start, int end,
                                 List<String> chunkIds, List<String> requiredIds) {
        ObjectNode node = questions.addObject();
        node.put("id", id);
        node.put("type", "synthetic_fact");
        node.put("difficulty", "easy");
        node.put("question", question);
        node.put("expected_answer", expected);
        ArrayNode facts = node.putArray("required_facts");
        facts.add(id + ".f1");
        ArrayNode docs = node.putArray("answer_documents");
        documents.forEach(docs::add);
        ObjectNode locator = node.putObject("locator");
        locator.put("path", locatorPath);
        locator.put("start_line", start);
        locator.put("end_line", end);
        ObjectNode gold = node.putObject("gold").putObject("s1");
        ArrayNode ids = gold.putArray("chunk_ids");
        chunkIds.forEach(ids::add);
        ArrayNode required = gold.putArray("required_chunk_ids");
        requiredIds.forEach(required::add);
        node.put("source_check", "synthetic");
    }

    private static ObjectNode experimentJson() {
        ObjectNode root = MAPPER.createObjectNode();
        root.put("schema_version", 1);
        root.put("command", "eval");
        root.put("experiment_id", "review-fixture");
        root.put("dataset_id", "review-fixture");
        root.put("synthetic", true);
        root.put("questions_file", questionsFile.toString());
        root.put("questions", 3);
        ObjectNode index = root.putObject("index");
        index.put("id", "s1");
        index.put("key", "s1");
        index.put("dir", "fixture-index");
        index.put("strategy", "structured");
        index.put("chunks", 5);
        index.put("embedder", "hash-256");
        index.put("dim", 256);
        ObjectNode retrieval = root.putObject("retrieval");
        retrieval.put("top_k", 5);
        retrieval.put("candidate_pool", 50);
        retrieval.put("rrf_k", 60);
        retrieval.put("bm25", true);
        retrieval.put("knn", true);
        ObjectNode llm = root.putObject("llm");
        llm.put("name", "fake");
        llm.put("model", "deepseek-chat");
        llm.put("temperature", 0.0);
        llm.put("max_tokens", 1024);
        llm.put("context_chars", 6000);
        root.putArray("modes").add("rag").add("no-rag");
        root.put("retrieval_only", false);
        ObjectNode answers = root.putObject("answers");
        answers.put("written", 0);
        answers.put("reused", 6);
        answers.put("errors", 0);
        return root;
    }

    private static ObjectNode rubricJson() {
        ObjectNode root = MAPPER.createObjectNode();
        root.put("schema_version", 1);
        root.put("dataset", "synthetic");
        root.put("experiment_id", "review-fixture");
        root.put("index", "s1");
        root.put("top_k", 5);
        root.put("model", "deepseek-chat");
        root.put("temperature", 0.0);
        ObjectNode retrieval = root.putObject("retrieval");
        ObjectNode manual = retrieval.putObject("questions");
        for (String id : List.of("q01", "q02", "q03")) {
            ObjectNode item = manual.putObject(id);
            item.put("manual_hit", "yes");
            item.put("rationale", "synthetic");
        }
        ArrayNode answers = root.putArray("answers");
        verdict(answers, "q01", "rag", "correct", "correct", true, List.of("q01.f1"));
        verdict(answers, "q01", "no-rag", "partial", "generation_miss", true, List.of("q01.f1"));
        verdict(answers, "q02", "rag", "partial", "generation_miss", true, List.of("q02.f1"));
        verdict(answers, "q02", "no-rag", "none", "none", true, List.of());
        verdict(answers, "q03", "rag", "incorrect", "retrieval_miss", true, List.of());
        verdict(answers, "q03", "no-rag", "incorrect", "generation_miss", true, List.of());
        return root;
    }

    private static void verdict(ArrayNode answers, String questionId, String mode,
                                String correctness, String category, boolean citationsValid,
                                List<String> facts) {
        ObjectNode node = answers.addObject();
        node.put("question_id", questionId);
        node.put("mode", mode);
        node.put("correctness", correctness);
        node.put("error_category", category);
        node.put("citations_valid", citationsValid);
        ArrayNode factsNode = node.putArray("facts_hit");
        facts.forEach(factsNode::add);
    }

    private static void writeAnswers(Path dir) throws IOException {
        answer(dir, "q01", "rag", "RAG answer one", prompt(C1, "docs/a.md"));
        answer(dir, "q01", "no-rag", "NO-RAG answer one", "");
        answer(dir, "q02", "rag", "RAG answer two", prompt(C2, "docs/c.md") + "\n"
                + prompt(C3, "docs/c.md"));
        answer(dir, "q02", "no-rag", "NO-RAG answer two", "");
        // q03: required chunk есть в prompt, но отсутствует в top-k — hit обязан быть нет.
        answer(dir, "q03", "rag", "RAG answer three", prompt(C4, "docs/e.md"));
        answer(dir, "q03", "no-rag", "NO-RAG answer three", "");
    }

    private static String prompt(String chunkId, String file) {
        return "[1] file=" + file + " section=S chunk_id=" + chunkId + " lines=1-2";
    }

    private static void answer(Path dir, String questionId, String mode, String text, String prompt)
            throws IOException {
        ObjectNode node = MAPPER.createObjectNode();
        node.put("question_id", questionId);
        node.put("mode", mode);
        node.put("answer", text);
        node.put("user_prompt", prompt);
        writeJson(dir.resolve(questionId + "-" + mode + ".json"), node);
    }

    private static void writeRetrieval(Path dir) throws IOException {
        retrieval(dir, "q01", List.of(C1, EXTRA));
        retrieval(dir, "q02", List.of(C2, C3, EXTRA));
        // q03: required C4 отсутствует в top-k.
        retrieval(dir, "q03", List.of(EXTRA, C1));
    }

    private static void retrieval(Path dir, String questionId, List<String> ids) throws IOException {
        ObjectNode root = MAPPER.createObjectNode();
        root.put("question_id", questionId);
        ArrayNode hits = root.putArray("hits");
        for (String id : ids) {
            hits.addObject().put("chunk_id", id);
        }
        writeJson(dir.resolve(questionId + ".json"), root);
    }

    private static void writeJson(Path file, JsonNode node) throws IOException {
        Path parent = file.getParent();
        if (parent != null) {
            Files.createDirectories(parent);
        }
        Files.writeString(file, MAPPER.writerWithDefaultPrettyPrinter().writeValueAsString(node),
                StandardCharsets.UTF_8);
    }

    private record Captured(int code, String stdout, String stderr) {

        private String output() {
            return stdout;
        }

        private String error() {
            return stderr;
        }
    }

    private static Captured runCli(String... args) {
        PrintStream originalOut = System.out;
        PrintStream originalErr = System.err;
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        ByteArrayOutputStream err = new ByteArrayOutputStream();
        int code;
        try {
            System.setOut(new PrintStream(out, true, StandardCharsets.UTF_8));
            System.setErr(new PrintStream(err, true, StandardCharsets.UTF_8));
            code = Day22Cli.run(args);
        } finally {
            System.setOut(originalOut);
            System.setErr(originalErr);
        }
        return new Captured(code, out.toString(StandardCharsets.UTF_8),
                err.toString(StandardCharsets.UTF_8));
    }
}
