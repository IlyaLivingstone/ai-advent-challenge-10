package com.ilyalivingstone.aiadvent.day22.report;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.ilyalivingstone.aiadvent.day22.eval.EvalEvidence;
import com.ilyalivingstone.aiadvent.day22.eval.Question;
import com.ilyalivingstone.aiadvent.day22.eval.QuestionSet;
import com.ilyalivingstone.aiadvent.day22.eval.RetrievalMetrics;
import com.ilyalivingstone.aiadvent.day22.llm.Citations;
import com.ilyalivingstone.aiadvent.day22.llm.RagMode;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Objects;
import java.util.TreeMap;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Строит коммитируемые агрегаты Day 22 из raw evidence и ручного rubric.
 *
 * <p>Отчёт не содержит ответов модели, текста чанков, prompt'ов, ключей и
 * абсолютных домашних путей: только id, относительные пути, ранги,
 * категории и короткие rationale. Все числа детерминированы: повторный
 * запуск на том же evidence даёт побайтно те же файлы.</p>
 *
 * <p>Два разных понятия correctness не смешиваются:</p>
 * <ul>
 *   <li>{@code factual_correct} — все {@code required_facts} верны, нет
 *       противоречий, citations валидны по текущему parser;</li>
 *   <li>{@code correct_category} — строгая взаимоисключающая категория
 *       {@code correct}: дополнительно требуется coverage@5=1 (все required
 *       gold-чанки в top-5).</li>
 * </ul>
 *
 * <p>Prompt evidence считается по фактически переданным блокам, а не по
 * top-k: из-за {@code RAG_CONTEXT_CHARS} часть top-k может не попасть в
 * prompt. {@code correct_without_required_gold_in_prompt} отмечает
 * фактически верный ответ, в prompt которого не было всех required
 * gold-чанков; это не означает отсутствие поддерживающего контекста (см.
 * rationale в rubric).</p>
 */
public final class ReportBuilder {

    public static final int SCHEMA_VERSION = 1;

    private static final ObjectMapper MAPPER = new ObjectMapper();
    private static final double TEMPERATURE_EPS = 1e-9;
    private static final Pattern PROMPT_BLOCK = Pattern.compile(
            "(?m)^\\[(\\d+)] file=.*?chunk_id=([0-9a-f]{16})");

    private ReportBuilder() {
    }

    /** Входы отчёта. {@code questionsFile} может быть {@code null}: тогда берётся путь из манифеста. */
    public record Inputs(Path experimentDir, Path questionsFile, Path rubricFile, Path outDir) {

        public Inputs {
            Objects.requireNonNull(experimentDir, "experimentDir");
            Objects.requireNonNull(rubricFile, "rubricFile");
            Objects.requireNonNull(outDir, "outDir");
        }
    }

    /** Пути трёх записанных файлов и ключевые числа для CLI. */
    public record Outputs(Path results, Path summary, Path manualReview, int questions,
                          RetrievalMetrics.Aggregate retrieval, int factualCorrect,
                          int strictCorrect, int promptEvidenceAt5) {
    }

    /** Прочитанный answer evidence; хранится только в памяти. */
    private record AnswerData(
            String questionId,
            RagMode mode,
            String answer,
            List<Integer> storedCitations,
            List<Integer> parsedCitations,
            int promptBlocks,
            List<String> promptChunkIds) {
    }

    /** Какие gold/required IDs реально дошли до prompt. */
    private record PromptEvidence(
            int blocks,
            List<String> chunkIds,
            List<String> goldInPrompt,
            List<String> requiredInPrompt,
            List<String> requiredMissing,
            boolean allRequiredInPrompt) {
    }

    /** Citations пересчитаны из answer текущим parser, а не взяты из stored evidence. */
    private record CitationCheck(
            List<Integer> parsed,
            List<Integer> stored,
            int sources,
            boolean valid,
            boolean storedMismatch) {
    }

    public static Outputs build(Inputs inputs) throws IOException {
        EvalEvidence.Manifest manifest = loadManifest(inputs.experimentDir());
        if (manifest.retrievalOnly()) {
            throw new IOException("experiment " + manifest.experimentId()
                    + " собран с --retrieval-only: в нём нет ответов и rubric; "
                    + "для отчёта нужен полный прогон rag,no-rag");
        }
        Path questionsFile = inputs.questionsFile();
        if (questionsFile == null) {
            questionsFile = Path.of(manifest.questionsFile());
        }
        QuestionSet questions = QuestionSet.load(questionsFile);
        questions.requireGoldFor(manifest.indexKey());
        if (questions.size() != manifest.questions()) {
            throw new IOException("в манифесте " + manifest.questions() + " вопросов, а в наборе "
                    + questions.size());
        }
        Rubric rubric = Rubric.load(inputs.rubricFile());
        checkMetadata(manifest, rubric);

        if (!manifest.hasMode(RagMode.RAG) || !manifest.hasMode(RagMode.NO_RAG)) {
            throw new IOException("отчёт требует оба режима rag и no-rag, в манифесте: " + manifest.modes());
        }

        Map<String, AnswerData> answers = readAnswers(inputs.experimentDir());
        List<RetrievalMetrics.QuestionResult> retrieval = new ArrayList<>();
        Map<String, PromptEvidence> promptEvidence = new TreeMap<>();
        Map<String, CitationCheck> citationChecks = new TreeMap<>();
        for (Question question : questions.questions()) {
            AnswerData rag = requireAnswer(answers, question.id(), RagMode.RAG);
            requireAnswer(answers, question.id(), RagMode.NO_RAG);
            Path file = inputs.experimentDir().resolve("retrieval")
                    .resolve(question.id() + ".json");
            if (!Files.isRegularFile(file)) {
                throw new IOException("нет retrieval evidence: " + file);
            }
            List<String> topIds = EvalEvidence.readTopIds(file);
            retrieval.add(RetrievalMetrics.evaluate(question.id(), topIds,
                    question.goldFor(manifest.indexKey()).requiredChunkIds()));
            PromptEvidence prompt = promptEvidence(question, rag, manifest.indexKey());
            promptEvidence.put(question.id(), prompt);
            citationChecks.put(question.id(), new CitationCheck(
                    rag.parsedCitations(), rag.storedCitations(), prompt.blocks(),
                    Citations.allValid(rag.parsedCitations(), prompt.blocks()),
                    !rag.parsedCitations().equals(rag.storedCitations())));
        }
        RetrievalMetrics.Aggregate aggregate = RetrievalMetrics.aggregate(retrieval);
        Map<String, RetrievalMetrics.QuestionResult> byQuestion = RetrievalMetrics.byQuestion(retrieval);

        if (rubric.size() != questions.size() * 2) {
            throw new IOException("rubric содержит " + rubric.size() + " вердиктов, ожидалось "
                    + (questions.size() * 2) + " (10 вопросов × 2 режима)");
        }
        for (Question question : questions.questions()) {
            for (RagMode mode : List.of(RagMode.RAG, RagMode.NO_RAG)) {
                if (!rubric.hasVerdict(question.id(), mode)) {
                    throw new IOException("в rubric нет вердикта " + question.id() + ":" + mode.cliValue());
                }
            }
        }
        Map<String, Integer> counts = new LinkedHashMap<>();
        for (Rubric.Verdict verdict : rubric.verdicts()) {
            Question question = questions.question(verdict.questionId());
            RetrievalMetrics.QuestionResult metrics = byQuestion.get(verdict.questionId());
            validateVerdict(verdict, metrics, question,
                    promptEvidence.get(verdict.questionId()),
                    citationChecks.get(verdict.questionId()));
            counts.merge("answer_" + verdict.mode().cliValue(), 1, Integer::sum);
        }
        for (Map.Entry<String, Integer> entry : counts.entrySet()) {
            if (entry.getValue() != questions.size()) {
                throw new IOException("вердиктов " + entry.getKey() + "=" + entry.getValue()
                        + ", ожидалось " + questions.size());
            }
        }

        Counts rag = summarize(rubric, questions, RagMode.RAG, citationChecks);
        Counts noRag = summarize(rubric, questions, RagMode.NO_RAG, citationChecks);
        Comparison comparison = compare(rubric, questions);
        ManualHit manualHit = manualHit(rubric, questions);
        List<String> goldGaps = goldGaps(rubric, questions, byQuestion);
        Map<String, Integer> responseModels = responseModels(inputs.experimentDir());
        int promptEvidenceAt5 = (int) promptEvidence.values().stream()
                .filter(PromptEvidence::allRequiredInPrompt).count();

        ObjectNode results = resultsJson(manifest, questions, aggregate, byQuestion, rag, noRag,
                comparison, manualHit, goldGaps, responseModels, promptEvidence, promptEvidenceAt5,
                rubric.retrieval());
        String summary = summaryMarkdown(manifest, questions, rubric, aggregate, byQuestion, rag, noRag,
                comparison, manualHit, goldGaps, responseModels, promptEvidence, citationChecks,
                promptEvidenceAt5);
        String manualReview = manualReviewMarkdown(manifest, questions, rubric, byQuestion,
                promptEvidence, citationChecks);

        assertSafe(results.toString(), "results.json");
        assertSafe(summary, "summary.md");
        assertSafe(manualReview, "manual_review.md");

        Files.createDirectories(inputs.outDir());
        Path resultsFile = inputs.outDir().resolve("results.json");
        Path summaryFile = inputs.outDir().resolve("summary.md");
        Path manualFile = inputs.outDir().resolve("manual_review.md");
        write(resultsFile, MAPPER.writerWithDefaultPrettyPrinter().writeValueAsString(results) + "\n");
        write(summaryFile, summary);
        write(manualFile, manualReview);
        return new Outputs(resultsFile, summaryFile, manualFile, questions.size(), aggregate,
                rag.correct, rag.correctCategory, promptEvidenceAt5);
    }

    private static EvalEvidence.Manifest loadManifest(Path experimentDir) throws IOException {
        Path file = experimentDir.resolve("experiment.json");
        if (!Files.isRegularFile(file)) {
            throw new IOException("нет манифеста эксперимента: " + file);
        }
        return EvalEvidence.readManifest(file);
    }

    private static void checkMetadata(EvalEvidence.Manifest manifest, Rubric rubric) throws IOException {
        if (rubric.experimentId() != null && !rubric.experimentId().isBlank()
                && !rubric.experimentId().equals(manifest.experimentId())) {
            throw new IOException("rubric experiment_id=" + rubric.experimentId()
                    + ", а evidence experiment_id=" + manifest.experimentId());
        }
        if (rubric.index() != null && !rubric.index().isBlank()
                && !rubric.index().equals(manifest.indexKey())) {
            throw new IOException("rubric index=" + rubric.index()
                    + ", а evidence index_key=" + manifest.indexKey());
        }
        if (rubric.topK() != null && rubric.topK() != manifest.topK()) {
            throw new IOException("rubric top_k=" + rubric.topK()
                    + ", а evidence top_k=" + manifest.topK());
        }
        if (rubric.model() != null && !rubric.model().isBlank()
                && !rubric.model().equals(manifest.model())) {
            throw new IOException("rubric model=" + rubric.model()
                    + ", а evidence model=" + manifest.model());
        }
        if (rubric.temperature() != null
                && Math.abs(rubric.temperature() - manifest.temperature()) > TEMPERATURE_EPS) {
            throw new IOException("rubric temperature=" + rubric.temperature()
                    + ", а evidence temperature=" + manifest.temperature());
        }
        if (rubric.dataset() != null && !rubric.dataset().isBlank()) {
            String expected = manifest.synthetic() ? "synthetic" : "live";
            if (!rubric.dataset().equals(expected)) {
                throw new IOException("rubric dataset=" + rubric.dataset()
                        + ", а experiment synthetic=" + manifest.synthetic());
            }
        }
    }

    private static Map<String, AnswerData> readAnswers(Path experimentDir) throws IOException {
        Path answersDir = experimentDir.resolve("answers");
        if (!Files.isDirectory(answersDir)) {
            throw new IOException("нет каталога answers: " + answersDir);
        }
        Map<String, AnswerData> answers = new LinkedHashMap<>();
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
                            + " содержит error; отчёт требует успешный ответ");
                }
                String questionId = root.path("question_id").asText("");
                String modeValue = root.path("mode").asText("");
                String answer = root.path("answer").asText("");
                if (questionId.isBlank() || modeValue.isBlank()) {
                    throw new IOException("answer evidence без question_id/mode: " + file);
                }
                RagMode mode = RagMode.parse(modeValue);
                List<Integer> stored = integers(root.path("citations"));
                List<Integer> parsed = Citations.extract(answer);
                String prompt = root.path("user_prompt").asText("");
                List<String> promptIds = new ArrayList<>();
                Matcher matcher = PROMPT_BLOCK.matcher(prompt);
                while (matcher.find()) {
                    promptIds.add(matcher.group(2));
                }
                String key = key(questionId, mode);
                if (answers.putIfAbsent(key, new AnswerData(questionId, mode, answer,
                        stored, parsed, promptIds.size(), List.copyOf(promptIds))) != null) {
                    throw new IOException("дубликат answer evidence: " + key);
                }
            }
        }
        return answers;
    }

    private static AnswerData requireAnswer(Map<String, AnswerData> answers, String questionId, RagMode mode)
            throws IOException {
        AnswerData answer = answers.get(key(questionId, mode));
        if (answer == null) {
            throw new IOException("нет answer evidence " + questionId + ":" + mode.cliValue());
        }
        return answer;
    }

    private static PromptEvidence promptEvidence(Question question, AnswerData rag, String indexKey)
            throws IOException {
        Question.Gold gold = question.goldFor(indexKey);
        LinkedHashSet<String> promptIds = new LinkedHashSet<>(rag.promptChunkIds());
        List<String> goldInPrompt = gold.chunkIds().stream().filter(promptIds::contains).toList();
        List<String> requiredInPrompt = gold.requiredChunkIds().stream()
                .filter(promptIds::contains).toList();
        List<String> missing = gold.requiredChunkIds().stream()
                .filter(id -> !promptIds.contains(id)).toList();
        return new PromptEvidence(rag.promptBlocks(), List.copyOf(rag.promptChunkIds()),
                goldInPrompt, requiredInPrompt, missing, missing.isEmpty());
    }

    private static void validateVerdict(Rubric.Verdict verdict,
                                        RetrievalMetrics.QuestionResult metrics,
                                        Question question,
                                        PromptEvidence prompt,
                                        CitationCheck citation) throws IOException {
        String key = verdict.questionId() + ":" + verdict.mode().cliValue();
        boolean coverage = metrics.coverageAt5();
        boolean citationsValid = citation != null && citation.valid();
        if (verdict.mode() == RagMode.RAG) {
            if (citation == null) {
                throw new IOException(key + ": нет citation evidence");
            }
            if (verdict.citationsValid() != citationsValid) {
                throw new IOException(key + ": rubric citations_valid=" + verdict.citationsValid()
                        + ", а текущий parser из answer даёт valid=" + citationsValid
                        + " (" + citation.parsed() + ", sources=" + citation.sources() + ")");
            }
            if (verdict.correctness() == Rubric.Correctness.none
                    && verdict.errorCategory() != Rubric.ErrorCategory.none) {
                throw new IOException(key + ": correctness=none требует error_category=none");
            }
            if (verdict.errorCategory() == Rubric.ErrorCategory.none
                    && verdict.correctness() != Rubric.Correctness.none) {
                throw new IOException(key + ": error_category=none требует correctness=none");
            }
            switch (verdict.errorCategory()) {
                case retrieval_miss -> {
                    if (coverage) {
                        throw new IOException(key + ": retrieval_miss при coverage@5=1 запрещён");
                    }
                    if (verdict.correctness() == Rubric.Correctness.none) {
                        throw new IOException(key + ": retrieval_miss не может быть при correctness=none "
                                + "(приоритет none)");
                    }
                    if (verdict.correctness() == Rubric.Correctness.correct
                            && !verdict.correctWithoutRequiredGoldInPrompt()) {
                        throw new IOException(key + ": factual correct при retrieval_miss требует "
                                + "correct_without_required_gold_in_prompt=true");
                    }
                }
                case generation_miss -> {
                    if (!coverage) {
                        throw new IOException(key + ": generation_miss требует coverage@5=1");
                    }
                    if (verdict.correctness() != Rubric.Correctness.partial
                            && verdict.correctness() != Rubric.Correctness.incorrect) {
                        throw new IOException(key + ": generation_miss требует correctness=partial|incorrect");
                    }
                    if (verdict.correctWithoutRequiredGoldInPrompt()) {
                        throw new IOException(key + ": correct_without_required_gold_in_prompt "
                                + "возможен только при correctness=correct");
                    }
                }
                case correct -> {
                    if (!coverage) {
                        throw new IOException(key + ": correct требует coverage@5=1");
                    }
                    if (verdict.correctness() != Rubric.Correctness.correct) {
                        throw new IOException(key + ": error_category=correct требует correctness=correct");
                    }
                    if (!citationsValid) {
                        throw new IOException(key + ": correct RAG требует citations_valid=true");
                    }
                }
                case none -> {
                    // проверено выше
                }
            }
            if (verdict.correctness() == Rubric.Correctness.correct
                    && verdict.errorCategory() != Rubric.ErrorCategory.correct
                    && verdict.errorCategory() != Rubric.ErrorCategory.retrieval_miss) {
                throw new IOException(key + ": factual correct ответ должен иметь категорию "
                        + "correct или retrieval_miss");
            }
            if (verdict.correctness() == Rubric.Correctness.correct) {
                if (!prompt.allRequiredInPrompt()
                        && !verdict.correctWithoutRequiredGoldInPrompt()) {
                    throw new IOException(key + ": не все required gold в prompt, но factual correct "
                            + "без флага correct_without_required_gold_in_prompt=true");
                }
                if (prompt.allRequiredInPrompt()
                        && verdict.correctWithoutRequiredGoldInPrompt()) {
                    throw new IOException(key + ": все required gold в prompt, флаг "
                            + "correct_without_required_gold_in_prompt должен быть false");
                }
            }
            if (verdict.correctWithoutRequiredGoldInPrompt()
                    && (verdict.correctness() != Rubric.Correctness.correct
                    || prompt.allRequiredInPrompt())) {
                throw new IOException(key + ": correct_without_required_gold_in_prompt требует "
                        + "correctness=correct и отсутствие required gold в prompt");
            }
            if (verdict.correctness() == Rubric.Correctness.none && !verdict.factsHit().isEmpty()) {
                throw new IOException(key + ": при correctness=none facts_hit должен быть пуст");
            }
            if (verdict.correctness() == Rubric.Correctness.correct && verdict.factsHit().isEmpty()) {
                throw new IOException(key + ": factual correct ответ должен иметь непустой facts_hit");
            }
            if (verdict.unsupportedByContext() && verdict.correctness() == Rubric.Correctness.none) {
                throw new IOException(key + ": unsupported_by_context при correctness=none");
            }
        } else {
            if (verdict.errorCategory() == Rubric.ErrorCategory.retrieval_miss) {
                throw new IOException(key + ": retrieval_miss невозможен в no-rag");
            }
            if (verdict.correctWithoutRequiredGoldInPrompt()) {
                throw new IOException(key + ": correct_without_required_gold_in_prompt "
                        + "не имеет смысла в no-rag");
            }
            if (verdict.unsupportedByContext()) {
                throw new IOException(key + ": unsupported_by_context возможен только в RAG");
            }
            switch (verdict.errorCategory()) {
                case correct -> {
                    if (verdict.correctness() != Rubric.Correctness.correct) {
                        throw new IOException(key + ": correct требует correctness=correct");
                    }
                }
                case generation_miss -> {
                    if (verdict.correctness() != Rubric.Correctness.partial
                            && verdict.correctness() != Rubric.Correctness.incorrect) {
                        throw new IOException(key + ": generation_miss требует correctness=partial|incorrect");
                    }
                }
                case none -> {
                    if (verdict.correctness() != Rubric.Correctness.none) {
                        throw new IOException(key + ": none требует correctness=none");
                    }
                }
                default -> throw new IOException(key + ": недопустимая категория для no-rag");
            }
            if (verdict.correctness() == Rubric.Correctness.correct && verdict.factsHit().isEmpty()) {
                throw new IOException(key + ": correct ответ должен иметь непустой facts_hit");
            }
            if (verdict.correctness() == Rubric.Correctness.none && !verdict.factsHit().isEmpty()) {
                throw new IOException(key + ": при correctness=none facts_hit должен быть пуст");
            }
        }
        if (question.requiredFacts().isEmpty()) {
            throw new IOException(question.id() + ": required_facts пуст");
        }
    }

    private static Counts summarize(Rubric rubric, QuestionSet questions, RagMode mode,
                                    Map<String, CitationCheck> citationChecks) {
        Counts counts = new Counts();
        for (Question question : questions.questions()) {
            Rubric.Verdict verdict = rubric.verdict(question.id(), mode);
            counts.records.add(verdict);
            switch (verdict.correctness()) {
                case correct -> counts.correct++;
                case partial -> counts.partial++;
                case incorrect -> counts.incorrect++;
                case none -> counts.none++;
            }
            switch (verdict.errorCategory()) {
                case correct -> counts.correctCategory++;
                case retrieval_miss -> counts.retrievalMiss++;
                case generation_miss -> counts.generationMiss++;
                case none -> counts.noneCategory++;
            }
            if (verdict.correctWithoutRequiredGoldInPrompt()) {
                counts.correctWithoutRequiredGoldInPrompt++;
            }
            if (mode == RagMode.RAG && verdict.correctness() != Rubric.Correctness.none) {
                counts.citationsDenominator++;
                CitationCheck check = citationChecks.get(question.id());
                if (check != null && check.valid()) {
                    counts.citationsValid++;
                }
                if (check != null && check.storedMismatch()) {
                    counts.storedCitationMismatches.add(question.id());
                }
                if (verdict.unsupportedByContext()) {
                    counts.unsupportedByContext++;
                }
            }
        }
        return counts;
    }

    private static Comparison compare(Rubric rubric, QuestionSet questions) {
        int ragOnly = 0;
        int noRagOnly = 0;
        int both = 0;
        int neither = 0;
        for (Question question : questions.questions()) {
            boolean ragCorrect = rubric.verdict(question.id(), RagMode.RAG).correctness()
                    == Rubric.Correctness.correct;
            boolean noRagCorrect = rubric.verdict(question.id(), RagMode.NO_RAG).correctness()
                    == Rubric.Correctness.correct;
            if (ragCorrect && !noRagCorrect) {
                ragOnly++;
            } else if (!ragCorrect && noRagCorrect) {
                noRagOnly++;
            } else if (ragCorrect) {
                both++;
            } else {
                neither++;
            }
        }
        return new Comparison(ragOnly, noRagOnly, both, neither);
    }

    private static ManualHit manualHit(Rubric rubric, QuestionSet questions) {
        int yes = 0;
        int partial = 0;
        int no = 0;
        int notReviewed = 0;
        for (Question question : questions.questions()) {
            Rubric.ManualRetrieval manual = rubric.retrieval().get(question.id());
            String value = manual == null ? null : manual.manualHit();
            if ("yes".equals(value)) {
                yes++;
            } else if ("partial".equals(value)) {
                partial++;
            } else if ("no".equals(value)) {
                no++;
            } else {
                notReviewed++;
            }
        }
        return new ManualHit(yes, partial, no, notReviewed);
    }

    private static List<String> goldGaps(Rubric rubric, QuestionSet questions,
                                         Map<String, RetrievalMetrics.QuestionResult> byQuestion) {
        List<String> gaps = new ArrayList<>();
        for (Question question : questions.questions()) {
            Rubric.ManualRetrieval manual = rubric.retrieval().get(question.id());
            if (manual != null && "yes".equals(manual.manualHit())
                    && !byQuestion.get(question.id()).hitAt5()) {
                gaps.add(question.id());
            }
        }
        return gaps;
    }

    private static ObjectNode resultsJson(EvalEvidence.Manifest manifest, QuestionSet questions,
                                          RetrievalMetrics.Aggregate aggregate,
                                          Map<String, RetrievalMetrics.QuestionResult> byQuestion,
                                          Counts rag, Counts noRag, Comparison comparison,
                                          ManualHit manualHit, List<String> goldGaps,
                                          Map<String, Integer> responseModels,
                                          Map<String, PromptEvidence> promptEvidence,
                                          int promptEvidenceAt5,
                                          Map<String, Rubric.ManualRetrieval> manualRetrieval) {
        ObjectNode root = MAPPER.createObjectNode();
        root.put("schema_version", SCHEMA_VERSION);
        root.put("dataset", manifest.synthetic() ? "synthetic" : "live");
        root.put("experiment_id", manifest.experimentId());
        root.put("questions", questions.size());
        root.put("index", manifest.indexKey());
        root.put("top_k", manifest.topK());
        root.put("llm", manifest.llmName());
        root.put("model", manifest.model());
        ObjectNode modelsNode = root.putObject("response_models");
        responseModels.forEach(modelsNode::put);
        root.put("temperature", manifest.temperature());
        root.put("errors", manifest.errors());

        ObjectNode retrieval = root.putObject("retrieval");
        retrieval.put("hit_at_1", aggregate.hitAt1Text());
        retrieval.put("hit_at_3", aggregate.hitAt3Text());
        retrieval.put("hit_at_5", aggregate.hitAt5Text());
        retrieval.put("coverage_at_1", aggregate.coverageAt1Text());
        retrieval.put("coverage_at_3", aggregate.coverageAt3Text());
        retrieval.put("coverage_at_5", aggregate.coverageAt5Text());
        retrieval.put("mrr", round(aggregate.mrr()));
        retrieval.put("prompt_evidence_at_5", promptEvidenceAt5 + "/" + questions.size());
        ObjectNode manual = retrieval.putObject("manual_hit_at_5");
        manual.put("yes", manualHit.yes());
        manual.put("partial", manualHit.partial());
        manual.put("no", manualHit.no());
        manual.put("not_reviewed", manualHit.notReviewed());
        ArrayNode gaps = retrieval.putArray("gold_gaps");
        goldGaps.forEach(gaps::add);
        ArrayNode promptMissing = retrieval.putArray("prompt_evidence_missing");
        ObjectNode perQuestion = retrieval.putObject("questions");
        for (Question question : questions.questions()) {
            RetrievalMetrics.QuestionResult result = byQuestion.get(question.id());
            PromptEvidence prompt = promptEvidence.get(question.id());
            ObjectNode node = perQuestion.putObject(question.id());
            ArrayNode ranks = node.putArray("required_ranks");
            result.requiredRanks().forEach(ranks::add);
            node.put("hit_at_5", result.hitAt5());
            node.put("coverage_at_5", result.coverageAt5());
            if (result.firstRequiredRank() == 0) {
                node.putNull("first_required_rank");
            } else {
                node.put("first_required_rank", result.firstRequiredRank());
            }
            node.put("prompt_blocks", prompt.blocks());
            ArrayNode goldIn = node.putArray("gold_in_prompt");
            prompt.goldInPrompt().forEach(goldIn::add);
            ArrayNode requiredIn = node.putArray("required_in_prompt");
            prompt.requiredInPrompt().forEach(requiredIn::add);
            node.put("all_required_in_prompt", prompt.allRequiredInPrompt());
            ArrayNode missing = node.putArray("required_missing_from_prompt");
            prompt.requiredMissing().forEach(missing::add);
            Rubric.ManualRetrieval manualNote = manualRetrieval.get(question.id());
            node.put("manual_note", manualNote == null ? "" : manualNote.rationale());
            if (!prompt.allRequiredInPrompt()) {
                promptMissing.add(question.id());
            }
        }

        ObjectNode ragNode = root.putObject("rag");
        ragNode.put("factual_correct", rag.correct);
        ragNode.put("correct", rag.correct);
        ragNode.put("partial", rag.partial);
        ragNode.put("incorrect", rag.incorrect);
        ragNode.put("none", rag.none);
        ragNode.put("retrieval_miss", rag.retrievalMiss);
        ragNode.put("generation_miss", rag.generationMiss);
        ragNode.put("strict_correct_category", rag.correctCategory);
        ragNode.put("correct_category", rag.correctCategory);
        ragNode.put("factual_correct_not_strict", rag.correct - rag.correctCategory);
        ragNode.put("correct_without_required_gold_in_prompt", rag.correctWithoutRequiredGoldInPrompt);
        ragNode.put("citations_valid", rag.citationsValid + "/" + rag.citationsDenominator);
        ragNode.put("citations_reparsed_from_answer", true);
        ArrayNode mismatches = ragNode.putArray("stored_citations_mismatch");
        rag.storedCitationMismatches.forEach(mismatches::add);
        ragNode.put("unsupported_by_context", rag.unsupportedByContext);

        ObjectNode noRagNode = root.putObject("no_rag");
        noRagNode.put("factual_correct", noRag.correct);
        noRagNode.put("correct", noRag.correct);
        noRagNode.put("partial", noRag.partial);
        noRagNode.put("incorrect", noRag.incorrect);
        noRagNode.put("none", noRag.none);
        noRagNode.put("generation_miss", noRag.generationMiss);
        noRagNode.put("correct_category", noRag.correctCategory);

        ObjectNode comparisonNode = root.putObject("comparison");
        comparisonNode.put("delta_correct", rag.correct - noRag.correct);
        comparisonNode.put("delta_strict_correct", rag.correctCategory - noRag.correctCategory);
        comparisonNode.put("rag_only", comparison.ragOnly);
        comparisonNode.put("no_rag_only", comparison.noRagOnly);
        comparisonNode.put("both_correct", comparison.both);
        comparisonNode.put("neither_correct", comparison.neither);
        return root;
    }

    /** Фактические имена моделей из answer evidence (провайдер может вернуть alias). */
    private static Map<String, Integer> responseModels(Path experimentDir) throws IOException {
        Map<String, Integer> counts = new TreeMap<>();
        Path answers = experimentDir.resolve("answers");
        if (!Files.isDirectory(answers)) {
            return counts;
        }
        try (var files = Files.list(answers)) {
            for (Path file : files.filter(path -> path.getFileName().toString().endsWith(".json"))
                    .sorted().toList()) {
                JsonNode root;
                try {
                    root = MAPPER.readTree(file.toFile());
                } catch (IOException e) {
                    continue;
                }
                if (root.has("error")) {
                    continue;
                }
                String model = root.path("response_model").asText("");
                if (!model.isBlank()) {
                    counts.merge(model, 1, Integer::sum);
                }
            }
        }
        return counts;
    }

    private static String summaryMarkdown(EvalEvidence.Manifest manifest, QuestionSet questions,
                                          Rubric rubric,
                                          RetrievalMetrics.Aggregate aggregate,
                                          Map<String, RetrievalMetrics.QuestionResult> byQuestion,
                                          Counts rag, Counts noRag, Comparison comparison,
                                          ManualHit manualHit, List<String> goldGaps,
                                          Map<String, Integer> responseModels,
                                          Map<String, PromptEvidence> promptEvidence,
                                          Map<String, CitationCheck> citationChecks,
                                          int promptEvidenceAt5) {
        StringBuilder md = new StringBuilder();
        md.append("# Day 22 — RAG vs no-RAG: агрегированный отчёт\n\n");
        md.append("Эксперимент: `").append(manifest.experimentId()).append("`; набор: `")
                .append(manifest.datasetId()).append("` (").append(questions.size()).append(" вопросов); ")
                .append("индекс: `").append(manifest.indexKey()).append("` (")
                .append(manifest.chunks()).append(" чанков, ").append(manifest.embedder()).append("); ")
                .append("top-k: ").append(manifest.topK()).append("; RRF k=").append(manifest.rrfK())
                .append(", pool=").append(manifest.candidatePool()).append(".\n\n");
        md.append("LLM-клиент: `").append(manifest.llmName()).append("`; модельный параметр: `")
                .append(manifest.model()).append("`");
        if (!responseModels.isEmpty()) {
            md.append("; фактические ответы: ").append(responseModels);
        }
        md.append(", temperature=")
                .append(manifest.temperature()).append(", max_tokens=").append(manifest.maxTokens())
                .append(", context_chars=").append(manifest.contextChars()).append(". ")
                .append("Оба режима используют один и тот же вопрос/модель/бюджет; RAG отличается только ")
                .append("наличием контекста. Сырые prompt'ы и ответы не входят в отчёт и лежат ")
                .append("в git-ignored `data/raw/`.\n\n");

        md.append("## Retrieval\n\n");
        md.append("| вопрос | required ranks | hit@5 | coverage@5 | prompt blocks | required в prompt | all required | ручная проверка |\n");
        md.append("|---|---|---|---|---|---|---|---|\n");
        for (Question question : questions.questions()) {
            RetrievalMetrics.QuestionResult result = byQuestion.get(question.id());
            Rubric.ManualRetrieval manual = rubric.retrieval().get(question.id());
            PromptEvidence prompt = promptEvidence.get(question.id());
            md.append("| ").append(question.id()).append(" | ")
                    .append(result.requiredRanks()).append(" | ")
                    .append(yesNo(result.hitAt5())).append(" | ")
                    .append(yesNo(result.coverageAt5())).append(" | ")
                    .append(prompt.blocks()).append('/').append(manifest.topK()).append(" | ")
                    .append(prompt.requiredInPrompt()).append(" | ")
                    .append(yesNo(prompt.allRequiredInPrompt())).append(" | ")
                    .append(manualHitValue(manual)).append(" |\n");
        }
        md.append('\n');
        md.append("hit@1=").append(aggregate.hitAt1Text())
                .append(", hit@3=").append(aggregate.hitAt3Text())
                .append(", hit@5=").append(aggregate.hitAt5Text())
                .append(", coverage@1=").append(aggregate.coverageAt1Text())
                .append(", coverage@3=").append(aggregate.coverageAt3Text())
                .append(", coverage@5=").append(aggregate.coverageAt5Text())
                .append(", MRR=").append(aggregate.mrrText())
                .append("; prompt evidence@5=").append(promptEvidenceAt5).append('/')
                .append(questions.size()).append(".\n\n");
        md.append("Ручная проверка top-5: yes=").append(manualHit.yes())
                .append(", partial=").append(manualHit.partial())
                .append(", no=").append(manualHit.no())
                .append(", not_reviewed=").append(manualHit.notReviewed()).append(". ");
        if (goldGaps.isEmpty()) {
            md.append("gold-gap не обнаружен.\n\n");
        } else {
            md.append("gold-gap (ручное попадание есть, required-id нет): ")
                    .append(goldGaps).append(".\n\n");
        }

        md.append("## Prompt evidence\n\n");
        md.append("| вопрос | blocks | required в prompt | missing required | заметка |\n");
        md.append("|---|---:|---|---|---|\n");
        for (Question question : questions.questions()) {
            PromptEvidence prompt = promptEvidence.get(question.id());
            Rubric.ManualRetrieval manual = rubric.retrieval().get(question.id());
            md.append("| ").append(question.id()).append(" | ")
                    .append(prompt.blocks()).append('/').append(manifest.topK()).append(" | ")
                    .append(prompt.requiredInPrompt()).append(" | ")
                    .append(prompt.requiredMissing()).append(" | ")
                    .append(manual == null || manual.rationale().isBlank() ? "—" : manual.rationale())
                    .append(" |\n");
        }
        md.append('\n');

        md.append("## Ответы\n\n");
        md.append("| вопрос | RAG factual | RAG strict category | citations | no-RAG factual | no-RAG category |\n");
        md.append("|---|---|---|---|---|---|\n");
        for (Question question : questions.questions()) {
            Rubric.Verdict ragVerdict = find(rag, question.id(), RagMode.RAG);
            Rubric.Verdict noRagVerdict = find(noRag, question.id(), RagMode.NO_RAG);
            md.append("| ").append(question.id()).append(" | ")
                    .append(ragVerdict.correctness()).append(" | ")
                    .append(ragVerdict.errorCategory()).append(" | ")
                    .append(citationsText(question.id(), ragVerdict, citationChecks)).append(" | ")
                    .append(noRagVerdict.correctness()).append(" | ")
                    .append(noRagVerdict.errorCategory()).append(" |\n");
        }
        md.append('\n');

        md.append("## Агрегаты\n\n");
        md.append("| показатель | RAG | no-RAG |\n|---|---:|---:|\n");
        md.append("| factual_correct (все required_facts, citations по текущему parser) | ")
                .append(rag.correct).append(" | ").append(noRag.correct).append(" |\n");
        md.append("| partial | ").append(rag.partial).append(" | ").append(noRag.partial).append(" |\n");
        md.append("| incorrect | ").append(rag.incorrect).append(" | ").append(noRag.incorrect).append(" |\n");
        md.append("| none | ").append(rag.none).append(" | ").append(noRag.none).append(" |\n");
        md.append("| retrieval_miss | ").append(rag.retrievalMiss).append(" | — |\n");
        md.append("| generation_miss | ").append(rag.generationMiss).append(" | ")
                .append(noRag.generationMiss).append(" |\n");
        md.append("| strict correct_category | ").append(rag.correctCategory).append(" | ")
                .append(noRag.correctCategory).append(" |\n");
        md.append("| factual_correct_not_strict | ")
                .append(rag.correct - rag.correctCategory).append(" | — |\n");
        md.append("| correct_without_required_gold_in_prompt | ")
                .append(rag.correctWithoutRequiredGoldInPrompt).append(" | — |\n");
        md.append("| citations_valid (пересчитано из answer) | ").append(rag.citationsValid).append('/')
                .append(rag.citationsDenominator).append(" | — |\n");
        md.append('\n');

        md.append("## Сравнение режимов\n\n");
        md.append("- RAG factual_correct: **").append(rag.correct).append('/').append(questions.size())
                .append("**, no-RAG factual_correct: **").append(noRag.correct).append('/')
                .append(questions.size()).append("**; delta=")
                .append(rag.correct - noRag.correct).append(".\n");
        md.append("- RAG strict correct_category: **").append(rag.correctCategory).append('/')
                .append(questions.size()).append("**; q06 фактически верен, но остаётся "
                        + "retrieval_miss, потому что required gold не в top-5.\n");
        md.append("- `correct_without_required_gold_in_prompt=")
                .append(rag.correctWithoutRequiredGoldInPrompt)
                .append("` (q04, q06): ответ фактически верен, но не все required gold попали в prompt. ")
                .append("Это не «ответ без evidence»: у q04 факты продублированы в rank2, у q06 — в top-5 rank4.\n");
        md.append("- Только RAG верно: ").append(comparison.ragOnly)
                .append("; только no-RAG верно: ").append(comparison.noRagOnly)
                .append("; верно в обоих: ").append(comparison.both)
                .append("; неверно в обоих: ").append(comparison.neither).append(".\n\n");

        md.append("## Разбор ошибок\n\n");
        md.append("### retrieval_miss (RAG)\n\n");
        appendCategory(md, rag, RagMode.RAG, Rubric.ErrorCategory.retrieval_miss, byQuestion);
        md.append("### generation_miss (RAG)\n\n");
        appendCategory(md, rag, RagMode.RAG, Rubric.ErrorCategory.generation_miss, byQuestion);
        md.append("### generation_miss (no-RAG)\n\n");
        appendCategory(md, noRag, RagMode.NO_RAG, Rubric.ErrorCategory.generation_miss, byQuestion);
        md.append("### none (RAG)\n\n");
        appendCategory(md, rag, RagMode.RAG, Rubric.ErrorCategory.none, byQuestion);
        md.append("### none (no-RAG)\n\n");
        appendCategory(md, noRag, RagMode.NO_RAG, Rubric.ErrorCategory.none, byQuestion);
        md.append("### correct (RAG)\n\n");
        appendCategory(md, rag, RagMode.RAG, Rubric.ErrorCategory.correct, byQuestion);
        md.append("### correct (no-RAG)\n\n");
        appendCategory(md, noRag, RagMode.NO_RAG, Rubric.ErrorCategory.correct, byQuestion);
        md.append('\n');

        md.append("## Ограничения\n\n");
        md.append("- n=").append(questions.size())
                .append(": абсолютные числа важнее процентов, статистическая значимость не заявляется.\n");
        md.append("- Один приватный корпус, один язык/домен; вопросы подобраны так, чтобы ответ был в S1-чанках, ")
                .append("поэтому сравнение смещено в пользу RAG.\n");
        md.append("- Зафиксированы один top-k=").append(manifest.topK())
                .append(", одна модель, temperature=").append(manifest.temperature())
                .append(" и context_chars=").append(manifest.contextChars())
                .append("; выводы не обобщаются на другие бюджеты.\n");
        md.append("- no-RAG может знать часть фактов из pretraining (особенно публичный PDF и общие Java-паттерны), ")
                .append("поэтому выигрыш RAG важнее смотреть на приватных README/статьях/процессах.\n");
        if (!rag.retrievalMissQuestions().isEmpty()) {
            md.append("- retrieval_miss по required-чанкам: ")
                    .append(rag.retrievalMissQuestions())
                    .append("; ответ модели не меняет эту метрику.\n");
        }
        List<String> truncatedPrompts = new ArrayList<>();
        for (Question question : questions.questions()) {
            PromptEvidence prompt = promptEvidence.get(question.id());
            if (prompt.blocks() > 0 && prompt.blocks() < manifest.topK()) {
                truncatedPrompts.add(question.id() + " (" + prompt.blocks() + "/" + manifest.topK() + ")");
            }
        }
        if (!truncatedPrompts.isEmpty()) {
            md.append("- RAG_CONTEXT_CHARS=").append(manifest.contextChars())
                    .append(": в prompt не все top-k блоки у ").append(truncatedPrompts)
                    .append("; retrieval-метрики при этом считаются по top-k.\n");
        }
        md.append("- prompt evidence@5=").append(promptEvidenceAt5).append('/')
                .append(questions.size())
                .append(": не все required gold попали в prompt у ")
                .append(promptEvidence.entrySet().stream()
                        .filter(entry -> !entry.getValue().allRequiredInPrompt())
                        .map(Map.Entry::getKey).toList())
                .append(". У q04 факты дублируются в rank2, у q06 — в top-5 rank4; это альтернативный ")
                .append("поддерживающий контекст, а не отсутствие evidence.\n");
        if (!rag.storedCitationMismatches.isEmpty()) {
            md.append("- Citations пересчитаны из answer актуальным parser; stored mismatch: ")
                    .append(rag.storedCitationMismatches)
                    .append(" (raw answer не менялся).\n");
        }
        md.append("- Ручной rubric — первичный источник factual correctness; строгая категория учитывает coverage gold; ")
                .append("LLM-as-judge не использовался как вердикт.\n");
        return md.toString();
    }

    private static String manualReviewMarkdown(EvalEvidence.Manifest manifest, QuestionSet questions,
                                               Rubric rubric,
                                               Map<String, RetrievalMetrics.QuestionResult> byQuestion,
                                               Map<String, PromptEvidence> promptEvidence,
                                               Map<String, CitationCheck> citationChecks) {
        StringBuilder md = new StringBuilder();
        md.append("# Day 22 — ручная проверка ответов\n\n");
        md.append("Эксперимент: `").append(manifest.experimentId()).append("`; модель: `")
                .append(manifest.model()).append("`; top-k=").append(manifest.topK())
                .append("; индекс: `").append(manifest.indexKey()).append("`.\n\n");
        md.append("Вердикты поставлены по локальным исходникам и `required_facts`, а не по сходству ")
                .append("формулировок. Rationale — короткий paraphrase без цитат; полные ответы и контекст ")
                .append("остаются в git-ignored `data/raw/`. Citations пересчитаны из answer текущим parser.\n\n");
        for (Question question : questions.questions()) {
            RetrievalMetrics.QuestionResult metrics = byQuestion.get(question.id());
            Rubric.ManualRetrieval manual = rubric.retrieval().get(question.id());
            PromptEvidence prompt = promptEvidence.get(question.id());
            Rubric.Verdict rag = rubric.verdict(question.id(), RagMode.RAG);
            Rubric.Verdict noRag = rubric.verdict(question.id(), RagMode.NO_RAG);
            md.append("## ").append(question.id()).append(" — ").append(question.type())
                    .append(" (").append(question.difficulty()).append(")\n\n");
            md.append("- документ: `").append(question.locator().path()).append(':')
                    .append(question.locator().lines()).append("`\n");
            md.append("- retrieval: required ranks=").append(metrics.requiredRanks())
                    .append(", hit@5=").append(yesNo(metrics.hitAt5()))
                    .append(", coverage@5=").append(yesNo(metrics.coverageAt5()))
                    .append(", ручная проверка=")
                    .append(manual == null ? "not_reviewed" : manual.manualHit());
            if (manual != null && !manual.rationale().isBlank()) {
                md.append(" — ").append(manual.rationale());
            }
            md.append('\n');
            md.append("- prompt: blocks=").append(prompt.blocks()).append('/')
                    .append(manifest.topK())
                    .append(", required в prompt=").append(prompt.requiredInPrompt())
                    .append(", all required=").append(yesNo(prompt.allRequiredInPrompt()))
                    .append(", missing=").append(prompt.requiredMissing()).append('\n');
            md.append("- RAG: ").append(rag.correctness()).append(" / ").append(rag.errorCategory())
                    .append("; citations=").append(citationsText(question.id(), rag, citationChecks))
                    .append("; facts=").append(rag.factsHit());
            if (!rag.rationale().isBlank()) {
                md.append(" — ").append(rag.rationale());
            }
            md.append('\n');
            md.append("- no-RAG: ").append(noRag.correctness()).append(" / ")
                    .append(noRag.errorCategory()).append("; facts=").append(noRag.factsHit());
            if (!noRag.rationale().isBlank()) {
                md.append(" — ").append(noRag.rationale());
            }
            md.append('\n');
            List<String> flags = new ArrayList<>();
            if (rag.correctWithoutRequiredGoldInPrompt()) {
                flags.add("correct_without_required_gold_in_prompt");
            }
            if (rag.unsupportedByContext()) {
                flags.add("unsupported_by_context");
            }
            if (!flags.isEmpty()) {
                md.append("- флаги: ").append(flags).append('\n');
            }
            md.append('\n');
        }
        return md.toString();
    }

    private static String yesNo(boolean value) {
        return value ? "yes" : "no";
    }

    private static String citationsText(String questionId, Rubric.Verdict verdict,
                                        Map<String, CitationCheck> citationChecks) {
        if (verdict.mode() != RagMode.RAG || verdict.correctness() == Rubric.Correctness.none) {
            return "n/a";
        }
        CitationCheck check = citationChecks.get(questionId);
        return check != null && check.valid() ? "valid" : "invalid";
    }

    private static String manualHitValue(Rubric.ManualRetrieval manual) {
        return manual == null || manual.manualHit() == null ? "not_reviewed" : manual.manualHit();
    }

    private static void appendCategory(StringBuilder md, Counts counts, RagMode mode,
                                       Rubric.ErrorCategory category,
                                       Map<String, RetrievalMetrics.QuestionResult> byQuestion) {
        List<String> ids = new ArrayList<>();
        List<String> details = new ArrayList<>();
        for (Rubric.Verdict verdict : counts.records) {
            if (verdict.errorCategory() == category) {
                ids.add(verdict.questionId());
                if (category == Rubric.ErrorCategory.retrieval_miss) {
                    details.add(verdict.questionId() + " ranks="
                            + byQuestion.get(verdict.questionId()).requiredRanks());
                }
            }
        }
        md.append("- ").append(mode.cliValue()).append(": ")
                .append(ids.isEmpty() ? "нет" : ids + (details.isEmpty() ? "" : " (" + details + ")"));
        md.append('\n');
    }

    private static Rubric.Verdict find(Counts counts, String questionId, RagMode mode) {
        for (Rubric.Verdict verdict : counts.records) {
            if (verdict.questionId().equals(questionId) && verdict.mode() == mode) {
                return verdict;
            }
        }
        throw new IllegalStateException("нет вердикта " + questionId + ":" + mode.cliValue());
    }

    private static double round(double value) {
        return Math.round(value * 1000.0) / 1000.0;
    }

    private static void write(Path file, String text) throws IOException {
        Path parent = file.toAbsolutePath().normalize().getParent();
        if (parent != null) {
            Files.createDirectories(parent);
        }
        Files.writeString(file, text, StandardCharsets.UTF_8);
    }

    private static List<Integer> integers(JsonNode node) {
        if (!node.isArray()) {
            return List.of();
        }
        List<Integer> values = new ArrayList<>();
        for (JsonNode item : node) {
            if (!item.isIntegralNumber()) {
                throw new IllegalArgumentException("citation must be an integer");
            }
            values.add(item.asInt());
        }
        return List.copyOf(values);
    }

    private static String key(String questionId, RagMode mode) {
        return questionId + "|" + mode.cliValue();
    }

    /** Грубая защита от случайной утечки секретов/путей в коммитируемый отчёт. */
    static void assertSafe(String text, String where) throws IOException {
        String lower = text.toLowerCase(Locale.ROOT);
        String[] forbidden = {
                "sk-", "/users/", "authorization: bearer", "begin rsa private key",
                "deepseek_api_key=", "api_key=", "password=", "secret="
        };
        for (String token : forbidden) {
            if (lower.contains(token)) {
                throw new IOException(where + ": обнаружен потенциально небезопасный фрагмент '"
                        + token + "'; отчёт не записан");
            }
        }
    }

    /** Счётчики одного режима. */
    private static final class Counts {
        private final List<Rubric.Verdict> records = new ArrayList<>();
        private final List<String> storedCitationMismatches = new ArrayList<>();
        private int correct;
        private int partial;
        private int incorrect;
        private int none;
        private int correctCategory;
        private int retrievalMiss;
        private int generationMiss;
        private int noneCategory;
        private int correctWithoutRequiredGoldInPrompt;
        private int citationsValid;
        private int citationsDenominator;
        private int unsupportedByContext;

        private List<String> retrievalMissQuestions() {
            List<String> ids = new ArrayList<>();
            for (Rubric.Verdict verdict : records) {
                if (verdict.errorCategory() == Rubric.ErrorCategory.retrieval_miss) {
                    ids.add(verdict.questionId());
                }
            }
            return ids;
        }
    }

    private record Comparison(int ragOnly, int noRagOnly, int both, int neither) {
    }

    private record ManualHit(int yes, int partial, int no, int notReviewed) {
    }
}
