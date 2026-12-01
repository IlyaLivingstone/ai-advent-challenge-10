package com.ilyalivingstone.aiadvent.day22.report;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.ilyalivingstone.aiadvent.day22.llm.RagMode;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Objects;

/**
 * Ручной rubric Day 22 — первичный источник correctness.
 *
 * <p>Файл коммитится и не содержит приватного текста: только вердикты,
 * {@code facts_hit}, короткие paraphrase-rationale и флаги. Детерминированный
 * матчер фактов в отчёте не используется как вердикт; LLM-as-judge тоже не
 * вердикт.</p>
 */
public final class Rubric {

    public static final int SCHEMA_VERSION = 1;
    public static final int MAX_RATIONALE_CHARS = 200;

    private static final ObjectMapper MAPPER = new ObjectMapper();

    public enum Correctness {
        correct, partial, incorrect, none;

        public static Correctness parse(String value) {
            for (Correctness item : values()) {
                if (item.name().equals(value)) {
                    return item;
                }
            }
            throw new IllegalArgumentException("correctness должен быть correct|partial|incorrect|none, "
                    + "получено " + value);
        }
    }

    public enum ErrorCategory {
        correct, retrieval_miss, generation_miss, none;

        public static ErrorCategory parse(String value) {
            for (ErrorCategory item : values()) {
                if (item.name().equals(value)) {
                    return item;
                }
            }
            throw new IllegalArgumentException("error_category должен быть "
                    + "correct|retrieval_miss|generation_miss|none, получено " + value);
        }
    }

    /** Ручная проверка содержательного попадания в top-k. */
    public record ManualRetrieval(String manualHit, String rationale) {

        public ManualRetrieval {
            if (manualHit != null) {
                String normalized = manualHit.trim().toLowerCase(Locale.ROOT);
                if (!List.of("yes", "partial", "no", "not_reviewed").contains(normalized)) {
                    throw new IllegalArgumentException("manual_hit должен быть yes|partial|no|not_reviewed, "
                            + "получено " + manualHit);
                }
                manualHit = normalized;
            }
            rationale = rationale == null ? "" : rationale;
            checkRationale(rationale, "retrieval");
        }
    }

    /** Один вердикт пары (вопрос, режим). */
    public record Verdict(
            String questionId,
            RagMode mode,
            List<String> factsHit,
            Correctness correctness,
            ErrorCategory errorCategory,
            boolean citationsValid,
            String rationale,
            boolean correctWithoutRequiredGoldInPrompt,
            boolean unsupportedByContext) {

        public Verdict {
            if (questionId == null || questionId.isBlank()) {
                throw new IllegalArgumentException("question_id must not be blank");
            }
            Objects.requireNonNull(mode, "mode");
            factsHit = List.copyOf(factsHit == null ? List.of() : factsHit);
            Objects.requireNonNull(correctness, "correctness");
            Objects.requireNonNull(errorCategory, "error_category");
            rationale = rationale == null ? "" : rationale;
            checkRationale(rationale, questionId + ":" + mode.cliValue());
        }
    }

    private final Path source;
    private final String dataset;
    private final String experimentId;
    private final String index;
    private final Integer topK;
    private final String model;
    private final Double temperature;
    private final Map<String, ManualRetrieval> retrieval;
    private final List<Verdict> verdicts;
    private final Map<String, Verdict> byKey;

    private Rubric(Path source, String dataset, String experimentId, String index, Integer topK,
                   String model, Double temperature, Map<String, ManualRetrieval> retrieval,
                   List<Verdict> verdicts, Map<String, Verdict> byKey) {
        this.source = source;
        this.dataset = dataset;
        this.experimentId = experimentId;
        this.index = index;
        this.topK = topK;
        this.model = model;
        this.temperature = temperature;
        this.retrieval = Map.copyOf(retrieval);
        this.verdicts = List.copyOf(verdicts);
        this.byKey = Map.copyOf(byKey);
    }

    public static Rubric load(Path file) throws IOException {
        if (!Files.isRegularFile(file)) {
            throw new IOException("нет файла rubric: " + file);
        }
        JsonNode root;
        try {
            root = MAPPER.readTree(file.toFile());
        } catch (IOException e) {
            throw new IOException("невалидный JSON в rubric " + file + ": " + e.getMessage(), e);
        }
        if (root == null || !root.isObject()) {
            throw new IOException("rubric должен быть JSON-объектом: " + file);
        }
        int schema = root.path("schema_version").asInt(0);
        if (schema != SCHEMA_VERSION) {
            throw new IOException("rubric schema_version должен быть " + SCHEMA_VERSION
                    + ", получено " + schema);
        }
        String dataset = text(root, "dataset");
        String experimentId = text(root, "experiment_id");
        String index = text(root, "index");
        Integer topK = root.has("top_k") && root.path("top_k").isNumber()
                ? root.path("top_k").asInt() : null;
        String model = text(root, "model");
        Double temperature = root.has("temperature") && root.path("temperature").isNumber()
                ? root.path("temperature").asDouble() : null;

        Map<String, ManualRetrieval> retrieval = new LinkedHashMap<>();
        JsonNode retrievalNode = root.path("retrieval");
        JsonNode questionsNode = retrievalNode.path("questions");
        if (questionsNode.isObject()) {
            questionsNode.fields().forEachRemaining(entry -> {
                JsonNode value = entry.getValue();
                retrieval.put(entry.getKey(), new ManualRetrieval(
                        text(value, "manual_hit"),
                        text(value, "rationale")));
            });
        }

        JsonNode answers = root.path("answers");
        if (!answers.isArray() || answers.isEmpty()) {
            throw new IOException("rubric answers должен быть непустым массивом: " + file);
        }
        List<Verdict> verdicts = new ArrayList<>(answers.size());
        Map<String, Verdict> byKey = new LinkedHashMap<>();
        for (int i = 0; i < answers.size(); i++) {
            JsonNode node = answers.get(i);
            try {
                Verdict verdict = parseVerdict(node);
                String key = key(verdict.questionId(), verdict.mode());
                if (byKey.putIfAbsent(key, verdict) != null) {
                    throw new IllegalArgumentException("дубликат вердикта " + key);
                }
                verdicts.add(verdict);
            } catch (IllegalArgumentException e) {
                throw new IOException("rubric answer #" + (i + 1) + ": " + e.getMessage(), e);
            }
        }
        return new Rubric(file, dataset, experimentId, index, topK, model, temperature,
                retrieval, verdicts, byKey);
    }

    private static Verdict parseVerdict(JsonNode node) {
        if (node == null || !node.isObject()) {
            throw new IllegalArgumentException("вердикт должен быть JSON-объектом");
        }
        String questionId = text(node, "question_id");
        if (questionId == null || questionId.isBlank()) {
            throw new IllegalArgumentException("отсутствует question_id");
        }
        String modeValue = text(node, "mode");
        if (modeValue == null) {
            throw new IllegalArgumentException("отсутствует mode");
        }
        RagMode mode = RagMode.parse(modeValue);
        List<String> facts = new ArrayList<>();
        JsonNode factsNode = node.path("facts_hit");
        if (factsNode.isArray()) {
            factsNode.forEach(item -> facts.add(item.asText()));
        } else if (!factsNode.isMissingNode() && !factsNode.isNull()) {
            throw new IllegalArgumentException("facts_hit должен быть массивом");
        }
        String correctness = text(node, "correctness");
        String category = text(node, "error_category");
        if (correctness == null || category == null) {
            throw new IllegalArgumentException("нужны correctness и error_category");
        }
        JsonNode citations = node.path("citations_valid");
        if (!citations.isBoolean()) {
            throw new IllegalArgumentException("citations_valid должен быть boolean");
        }
        return new Verdict(
                questionId,
                mode,
                facts,
                Correctness.parse(correctness),
                ErrorCategory.parse(category),
                citations.asBoolean(),
                text(node, "rationale"),
                node.path("correct_without_required_gold_in_prompt").asBoolean(false),
                node.path("unsupported_by_context").asBoolean(false));
    }

    private static void checkRationale(String rationale, String context) {
        if (rationale.length() > MAX_RATIONALE_CHARS) {
            throw new IllegalArgumentException(context + ": rationale длиннее "
                    + MAX_RATIONALE_CHARS + " символов (" + rationale.length() + ")");
        }
    }

    static String key(String questionId, RagMode mode) {
        return questionId + "|" + mode.cliValue();
    }

    public Path source() {
        return source;
    }

    public String dataset() {
        return dataset;
    }

    public String experimentId() {
        return experimentId;
    }

    public String index() {
        return index;
    }

    public Integer topK() {
        return topK;
    }

    public String model() {
        return model;
    }

    public Double temperature() {
        return temperature;
    }

    public Map<String, ManualRetrieval> retrieval() {
        return retrieval;
    }

    public List<Verdict> verdicts() {
        return verdicts;
    }

    public Verdict verdict(String questionId, RagMode mode) {
        Verdict verdict = byKey.get(key(questionId, mode));
        if (verdict == null) {
            throw new IllegalArgumentException("в rubric нет вердикта " + questionId + ":" + mode.cliValue());
        }
        return verdict;
    }

    public boolean hasVerdict(String questionId, RagMode mode) {
        return byKey.containsKey(key(questionId, mode));
    }

    public int size() {
        return verdicts.size();
    }

    private static String text(JsonNode node, String field) {
        JsonNode value = node.get(field);
        return value == null || value.isNull() ? null : value.asText();
    }
}
