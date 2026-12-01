package com.ilyalivingstone.aiadvent.day22.eval;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.ilyalivingstone.aiadvent.day22.llm.AskEvidence;
import com.ilyalivingstone.aiadvent.day22.llm.AskResult;
import com.ilyalivingstone.aiadvent.day22.llm.LlmException;
import com.ilyalivingstone.aiadvent.day22.llm.LlmSettings;
import com.ilyalivingstone.aiadvent.day22.llm.RagMode;
import com.ilyalivingstone.aiadvent.day22.retrieval.RetrievalConfig;
import com.ilyalivingstone.aiadvent.day22.retrieval.SearchHit;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;

/**
 * Raw evidence эксперимента Day 22 (git-ignored {@code data/raw/**}).
 *
 * <p>Здесь лежат prompt'ы, ответы, приватный контекст и метаданные — всё, что
 * нельзя коммитить. Коммитируемые отчёты строит {@code report.ReportBuilder}
 * только по агрегатам и метаданным, без текста ответов и чанков.</p>
 *
 * <p>Формат детерминирован: поля пишутся в фиксированном порядке, время
 * создания есть только в манифесте (raw), но не в отчётах.</p>
 */
public final class EvalEvidence {

    public static final int SCHEMA_VERSION = 1;

    private static final ObjectMapper MAPPER = new ObjectMapper();

    private EvalEvidence() {
    }

    /** Манифест одного эксперимента. */
    public record Manifest(
            String experimentId,
            String datasetId,
            boolean synthetic,
            String questionsFile,
            String indexId,
            String indexKey,
            String indexDir,
            String strategy,
            int chunks,
            String embedder,
            int dim,
            int topK,
            int candidatePool,
            int rrfK,
            boolean bm25,
            boolean knn,
            String llmName,
            String model,
            double temperature,
            int maxTokens,
            int contextChars,
            List<String> modes,
            boolean retrievalOnly,
            int questions,
            int answersWritten,
            int answersReused,
            int errors) {

        public Manifest {
            modes = List.copyOf(modes);
        }

        public boolean hasMode(RagMode mode) {
            return modes.contains(mode.cliValue());
        }
    }

    /** Пишет манифест; {@code createdAt} остаётся только в raw evidence. */
    public static void writeManifest(Path file, Manifest manifest, String createdAt) throws IOException {
        ObjectNode root = MAPPER.createObjectNode();
        root.put("schema_version", SCHEMA_VERSION);
        root.put("command", "eval");
        root.put("experiment_id", manifest.experimentId());
        root.put("created_at", createdAt);
        root.put("dataset_id", manifest.datasetId());
        root.put("synthetic", manifest.synthetic());
        root.put("questions_file", manifest.questionsFile());
        root.put("questions", manifest.questions());

        ObjectNode index = root.putObject("index");
        index.put("id", manifest.indexId());
        index.put("key", manifest.indexKey());
        index.put("dir", manifest.indexDir());
        index.put("strategy", manifest.strategy());
        index.put("chunks", manifest.chunks());
        index.put("embedder", manifest.embedder());
        index.put("dim", manifest.dim());

        ObjectNode retrieval = root.putObject("retrieval");
        retrieval.put("top_k", manifest.topK());
        retrieval.put("candidate_pool", manifest.candidatePool());
        retrieval.put("rrf_k", manifest.rrfK());
        retrieval.put("bm25", manifest.bm25());
        retrieval.put("knn", manifest.knn());

        ObjectNode llm = root.putObject("llm");
        llm.put("name", manifest.llmName());
        llm.put("model", manifest.model());
        llm.put("temperature", manifest.temperature());
        llm.put("max_tokens", manifest.maxTokens());
        llm.put("context_chars", manifest.contextChars());

        ArrayNode modes = root.putArray("modes");
        manifest.modes().forEach(modes::add);
        root.put("retrieval_only", manifest.retrievalOnly());
        ObjectNode answers = root.putObject("answers");
        answers.put("written", manifest.answersWritten());
        answers.put("reused", manifest.answersReused());
        answers.put("errors", manifest.errors());
        write(file, root);
    }

    public static Manifest readManifest(Path file) throws IOException {
        JsonNode root = read(file);
        JsonNode index = root.path("index");
        JsonNode retrieval = root.path("retrieval");
        JsonNode llm = root.path("llm");
        JsonNode answers = root.path("answers");
        List<String> modes = new ArrayList<>();
        root.path("modes").forEach(node -> modes.add(node.asText()));
        return new Manifest(
                text(root, "experiment_id"),
                text(root, "dataset_id"),
                root.path("synthetic").asBoolean(false),
                text(root, "questions_file"),
                text(index, "id"),
                text(index, "key"),
                text(index, "dir"),
                text(index, "strategy"),
                index.path("chunks").asInt(0),
                text(index, "embedder"),
                index.path("dim").asInt(0),
                retrieval.path("top_k").asInt(0),
                retrieval.path("candidate_pool").asInt(0),
                retrieval.path("rrf_k").asInt(0),
                retrieval.path("bm25").asBoolean(true),
                retrieval.path("knn").asBoolean(true),
                text(llm, "name"),
                text(llm, "model"),
                llm.path("temperature").asDouble(0.0),
                llm.path("max_tokens").asInt(0),
                llm.path("context_chars").asInt(0),
                List.copyOf(modes),
                root.path("retrieval_only").asBoolean(false),
                root.path("questions").asInt(0),
                answers.path("written").asInt(0),
                answers.path("reused").asInt(0),
                answers.path("errors").asInt(0));
    }

    /**
     * Пишет retrieval evidence одного вопроса. Текст чанков сюда не входит:
     * он уже есть в prompt'ах ответов и в исходном индексе; для ручной
     * проверки достаточно chunk id/рангов/score.
     */
    public static void writeRetrieval(Path file, String experimentId, Question question,
                                      String indexId, String indexKey, int topK,
                                      RetrievalConfig config, List<SearchHit> hits,
                                      RetrievalMetrics.QuestionResult metrics) throws IOException {
        ObjectNode root = MAPPER.createObjectNode();
        root.put("schema_version", SCHEMA_VERSION);
        root.put("command", "eval");
        root.put("experiment_id", experimentId);
        root.put("question_id", question.id());
        root.put("question_type", question.type());
        root.put("index", indexId);
        root.put("index_key", indexKey);
        root.put("top_k", topK);
        root.put("candidate_pool", config.candidatePool());
        root.put("rrf_k", config.rrfK());
        root.put("bm25", config.bm25());
        root.put("knn", config.knn());

        ArrayNode hitsNode = root.putArray("hits");
        for (int i = 0; i < hits.size(); i++) {
            SearchHit hit = hits.get(i);
            ObjectNode node = hitsNode.addObject();
            node.put("rank", i + 1);
            node.put("chunk_id", hit.chunkId());
            node.put("source", hit.source());
            node.put("file", hit.file());
            node.put("section", hit.section());
            node.put("lines", hit.lines());
            node.put("synthetic", hit.synthetic());
            putNullable(node, "bm25_rank", hit.bm25Rank());
            putNullable(node, "vector_rank", hit.vectorRank());
            node.put("rrf_score", hit.rrfScore());
        }
        ArrayNode gold = root.putArray("gold_chunk_ids");
        question.goldFor(indexKey).chunkIds().forEach(gold::add);
        ArrayNode required = root.putArray("required_chunk_ids");
        question.goldFor(indexKey).requiredChunkIds().forEach(required::add);
        ArrayNode ranks = root.putArray("required_ranks");
        metrics.requiredRanks().forEach(ranks::add);
        putNullable(root, "first_required_rank", metrics.firstRequiredRank() == 0 ? null : metrics.firstRequiredRank());
        root.put("hit_at_5", metrics.hitAt5());
        root.put("coverage_at_5", metrics.coverageAt5());
        write(file, root);
    }

    /** Читает ранжированные chunk ids из retrieval evidence. */
    public static List<String> readTopIds(Path file) throws IOException {
        JsonNode root = read(file);
        List<String> ids = new ArrayList<>();
        for (JsonNode hit : root.path("hits")) {
            ids.add(hit.path("chunk_id").asText());
        }
        return List.copyOf(ids);
    }

    /** Проверяет, что retrieval evidence читается и относится к той же паре индекс/top-k. */
    public static boolean retrievalEvidenceValid(Path file, String indexKey, int topK) {
        if (!Files.isRegularFile(file)) {
            return false;
        }
        try {
            JsonNode root = read(file);
            return root.has("hits") && root.path("hits").isArray()
                    && indexKey.equals(text(root, "index_key"))
                    && root.path("top_k").asInt(0) == topK;
        } catch (IOException | RuntimeException e) {
            return false;
        }
    }

    /**
     * Пишет answer evidence. Raw prompt/answer сохраняются через
     * {@link AskEvidence}, затем добавляется контекст эксперимента.
     */
    public static void writeAnswer(Path file, String experimentId, String indexKey,
                                   AskResult result, LlmSettings settings) throws IOException {
        AskEvidence.write(file, result, settings);
        ObjectNode root = (ObjectNode) read(file);
        root.put("command", "eval");
        root.put("experiment_id", experimentId);
        root.put("index_key", indexKey);
        write(file, root);
    }

    /** Ошибка LLM сохраняется как evidence, а не подменяется выдуманным ответом. */
    public static void writeAnswerError(Path file, String experimentId, String indexKey,
                                        String questionId, RagMode mode, String model,
                                        LlmException error) throws IOException {
        AskEvidence.writeError(file, questionId, mode, model, error);
        ObjectNode root = (ObjectNode) read(file);
        root.put("command", "eval");
        root.put("experiment_id", experimentId);
        root.put("index_key", indexKey);
        write(file, root);
    }

    /**
     * Успешный ответ пригоден для {@code --resume}: нет {@code error}, есть
     * текстовый {@code answer}, совпадают вопрос/режим.
     */
    public static boolean answerValid(Path file, String questionId, RagMode mode) {
        if (!Files.isRegularFile(file)) {
            return false;
        }
        try {
            JsonNode root = read(file);
            if (root.has("error")) {
                return false;
            }
            return questionId.equals(text(root, "question_id"))
                    && mode.cliValue().equals(text(root, "mode"))
                    && root.path("answer").isTextual()
                    && root.path("prompt_sha256").isTextual()
                    && root.path("retrieved_ids").isArray();
        } catch (IOException | RuntimeException e) {
            return false;
        }
    }

    /** Безопасный путь без абсолютного домашнего префикса. */
    public static String displayPath(Path path) {
        Path absolute = path.toAbsolutePath().normalize();
        Path cwd = Path.of("").toAbsolutePath().normalize();
        if (absolute.startsWith(cwd)) {
            Path relative = cwd.relativize(absolute);
            return relative.toString().isEmpty() ? "." : relative.toString();
        }
        String home = System.getProperty("user.home");
        if (home != null && !home.isBlank()) {
            Path homePath = Path.of(home).toAbsolutePath().normalize();
            if (absolute.startsWith(homePath)) {
                return "<home>/" + homePath.relativize(absolute);
            }
        }
        Path name = absolute.getFileName();
        return name == null ? absolute.toString() : name.toString();
    }

    private static JsonNode read(Path file) throws IOException {
        if (!Files.isRegularFile(file)) {
            throw new IOException("нет evidence-файла: " + file);
        }
        JsonNode root = MAPPER.readTree(file.toFile());
        if (root == null || !root.isObject()) {
            throw new IOException("evidence не JSON-объект: " + file);
        }
        return root;
    }

    private static void write(Path file, JsonNode root) throws IOException {
        Path parent = file.toAbsolutePath().normalize().getParent();
        if (parent != null) {
            Files.createDirectories(parent);
        }
        String json = MAPPER.writerWithDefaultPrettyPrinter().writeValueAsString(root) + "\n";
        Files.writeString(file, json, StandardCharsets.UTF_8);
    }

    private static String text(JsonNode node, String field) {
        JsonNode value = node.get(field);
        return value == null || value.isNull() ? null : value.asText();
    }

    private static void putNullable(ObjectNode node, String field, Integer value) {
        if (value == null) {
            node.putNull(field);
        } else {
            node.put(field, value);
        }
    }
}
