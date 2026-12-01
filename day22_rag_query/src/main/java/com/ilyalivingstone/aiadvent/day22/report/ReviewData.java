package com.ilyalivingstone.aiadvent.day22.report;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.ilyalivingstone.aiadvent.day22.eval.EvalEvidence;
import com.ilyalivingstone.aiadvent.day22.eval.Question;
import com.ilyalivingstone.aiadvent.day22.eval.QuestionSet;
import com.ilyalivingstone.aiadvent.day22.eval.RetrievalMetrics;
import com.ilyalivingstone.aiadvent.day22.llm.RagMode;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;

/**
 * Маленькое read-only API для компактных карточек review.
 *
 * <p>Читает ровно четыре источника: {@code questions.json} (вопрос,
 * {@code expected_answer}, {@code answer_documents}, locator),
 * {@code reports/rubric.json} (вердикты), raw answers эксперимента и
 * retrieval evidence. Ничего не пересчитывает и не пишет: агрегаты и
 * {@code results.json}/{@code summary.md}/{@code manual_review.md} остаются
 * зоной {@link ReportBuilder}.</p>
 *
 * <p>Семантика полей карточки:</p>
 * <ul>
 *   <li>{@code ragCorrect}/{@code noRagCorrect} — только
 *       {@link Rubric.Correctness#correct}; {@code partial}, {@code incorrect}
 *       и {@code none} дают {@code false} (в аудите JSON partial сохраняется);</li>
 *   <li>{@code requiredChunkInTopK} — все {@code required_chunk_ids} реально
 *       покрыты top-k retrieval (coverage@5), а не prompt evidence;</li>
 *   <li>{@code retrievalMiss}/{@code generationMiss} в summary — RAG
 *       {@code error_category} из rubric, без смешивания с no-RAG.</li>
 * </ul>
 */
public final class ReviewData {

    private static final ObjectMapper MAPPER = new ObjectMapper();

    private ReviewData() {
    }

    /** Карточка одного вопроса: ровно то, что печатает renderer. */
    public record Card(
            String questionId,
            String question,
            String expectedAnswer,
            List<String> answerDocuments,
            String locatorPath,
            int locatorStartLine,
            int locatorEndLine,
            String noRagAnswer,
            String ragAnswer,
            boolean ragCorrect,
            boolean noRagCorrect,
            boolean requiredChunkInTopK) {

        public Card {
            Objects.requireNonNull(questionId, "questionId");
            Objects.requireNonNull(question, "question");
            Objects.requireNonNull(expectedAnswer, "expectedAnswer");
            answerDocuments = List.copyOf(Objects.requireNonNull(answerDocuments, "answerDocuments"));
            Objects.requireNonNull(locatorPath, "locatorPath");
            noRagAnswer = noRagAnswer == null ? "" : noRagAnswer;
            ragAnswer = ragAnswer == null ? "" : ragAnswer;
        }

        /** {@code path:start-end} — locator относительно корня корпуса. */
        public String locator() {
            return locatorPath + ":" + locatorStartLine + "-" + locatorEndLine;
        }
    }

    /** Агрегаты, которые печатаются после карточек. */
    public record Summary(
            int questions,
            int ragCorrect,
            int noRagCorrect,
            int retrievalMiss,
            int generationMiss) {
    }

    /** Готовый набор карточек и ИТОГО. */
    public record Review(List<Card> cards, Summary summary) {

        public Review {
            cards = List.copyOf(Objects.requireNonNull(cards, "cards"));
            Objects.requireNonNull(summary, "summary");
        }
    }

    /**
     * Читает карточки из evidence. {@code questionsFile} может быть
     * {@code null}: тогда путь берётся из манифеста эксперимента.
     */
    public static Review load(Path experimentDir, Path questionsFile, Path rubricFile) throws IOException {
        Objects.requireNonNull(experimentDir, "experimentDir");
        Objects.requireNonNull(rubricFile, "rubricFile");

        EvalEvidence.Manifest manifest = EvalEvidence.readManifest(
                experimentDir.resolve("experiment.json"));
        Path questionsPath = questionsFile == null ? Path.of(manifest.questionsFile()) : questionsFile;
        QuestionSet questions = QuestionSet.load(questionsPath);
        questions.requireGoldFor(manifest.indexKey());
        Rubric rubric = Rubric.load(rubricFile);
        Map<String, String> answers = readAnswers(experimentDir);

        List<Card> cards = new ArrayList<>(questions.size());
        int ragCorrect = 0;
        int noRagCorrect = 0;
        int retrievalMiss = 0;
        int generationMiss = 0;
        for (Question question : questions.questions()) {
            String noRagAnswer = requireAnswer(answers, question.id(), RagMode.NO_RAG);
            String ragAnswer = requireAnswer(answers, question.id(), RagMode.RAG);
            boolean inTopK = inTopK(experimentDir, question, manifest.indexKey());
            Rubric.Verdict rag = rubric.verdict(question.id(), RagMode.RAG);
            Rubric.Verdict noRag = rubric.verdict(question.id(), RagMode.NO_RAG);
            boolean ragCorrectFlag = rag.correctness() == Rubric.Correctness.correct;
            boolean noRagCorrectFlag = noRag.correctness() == Rubric.Correctness.correct;
            if (ragCorrectFlag) {
                ragCorrect++;
            }
            if (noRagCorrectFlag) {
                noRagCorrect++;
            }
            if (rag.errorCategory() == Rubric.ErrorCategory.retrieval_miss) {
                retrievalMiss++;
            }
            if (rag.errorCategory() == Rubric.ErrorCategory.generation_miss) {
                generationMiss++;
            }
            cards.add(new Card(
                    question.id(),
                    question.question(),
                    question.expectedAnswer(),
                    question.answerDocuments(),
                    question.locator().path(),
                    question.locator().startLine(),
                    question.locator().endLine(),
                    noRagAnswer,
                    ragAnswer,
                    ragCorrectFlag,
                    noRagCorrectFlag,
                    inTopK));
        }
        return new Review(cards, new Summary(cards.size(), ragCorrect, noRagCorrect,
                retrievalMiss, generationMiss));
    }

    private static boolean inTopK(Path experimentDir, Question question, String indexKey)
            throws IOException {
        Path retrieval = experimentDir.resolve("retrieval").resolve(question.id() + ".json");
        if (!Files.isRegularFile(retrieval)) {
            throw new IOException("нет retrieval evidence: " + retrieval);
        }
        List<String> topIds = EvalEvidence.readTopIds(retrieval);
        return RetrievalMetrics.evaluate(question.id(), topIds,
                question.goldFor(indexKey).requiredChunkIds()).coverageAt5();
    }

    private static Map<String, String> readAnswers(Path experimentDir) throws IOException {
        Path answersDir = experimentDir.resolve("answers");
        if (!Files.isDirectory(answersDir)) {
            throw new IOException("нет каталога answers: " + answersDir);
        }
        Map<String, String> answers = new LinkedHashMap<>();
        try (var files = Files.list(answersDir)) {
            for (Path file : files.filter(path -> path.getFileName().toString().endsWith(".json"))
                    .sorted().toList()) {
                JsonNode root;
                try {
                    root = MAPPER.readTree(file.toFile());
                } catch (IOException e) {
                    throw new IOException("битый answer evidence " + file + ": " + e.getMessage(), e);
                }
                if (root.has("error")) {
                    throw new IOException("answer evidence " + file
                            + " содержит error; карточки требуют успешный ответ");
                }
                String questionId = root.path("question_id").asText("");
                String modeValue = root.path("mode").asText("");
                if (questionId.isBlank() || modeValue.isBlank()) {
                    throw new IOException("answer evidence без question_id/mode: " + file);
                }
                RagMode mode = RagMode.parse(modeValue);
                String key = key(questionId, mode);
                if (answers.putIfAbsent(key, root.path("answer").asText("")) != null) {
                    throw new IOException("дубликат answer evidence: " + key);
                }
            }
        }
        return answers;
    }

    private static String requireAnswer(Map<String, String> answers, String questionId, RagMode mode)
            throws IOException {
        String answer = answers.get(key(questionId, mode));
        if (answer == null) {
            throw new IOException("нет answer evidence " + questionId + ":" + mode.cliValue());
        }
        return answer;
    }

    private static String key(String questionId, RagMode mode) {
        return questionId + "|" + mode.cliValue();
    }
}
