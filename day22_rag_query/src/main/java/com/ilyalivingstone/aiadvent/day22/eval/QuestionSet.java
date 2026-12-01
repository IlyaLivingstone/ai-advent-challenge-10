package com.ilyalivingstone.aiadvent.day22.eval;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;

/**
 * Контрольный набор Day 22: {@code questions.json} или его synthetic-версия.
 *
 * <p>Загрузчик проверяет схему и gold-инварианты, но не привязывается к
 * числу вопросов: приёмочный набор содержит 10, offline fixture — 3.
 * Проверка «ровно 10» выполняется командой {@code validate-questions} и
 * тестами, а не моделью данных.</p>
 */
public final class QuestionSet {

    public static final int SCHEMA_VERSION = 1;

    private static final ObjectMapper MAPPER = new ObjectMapper();

    private final Path source;
    private final int schemaVersion;
    private final String datasetId;
    private final boolean synthetic;
    private final String corpusName;
    private final String corpusPathBase;
    private final String defaultIndex;
    private final List<Question> questions;
    private final Map<String, Question> byId;

    private QuestionSet(Path source, int schemaVersion, String datasetId, boolean synthetic,
                        String corpusName, String corpusPathBase, String defaultIndex,
                        List<Question> questions) {
        this.source = source;
        this.schemaVersion = schemaVersion;
        this.datasetId = datasetId;
        this.synthetic = synthetic;
        this.corpusName = corpusName;
        this.corpusPathBase = corpusPathBase;
        this.defaultIndex = defaultIndex;
        this.questions = List.copyOf(questions);
        Map<String, Question> map = new LinkedHashMap<>();
        for (Question question : this.questions) {
            Question previous = map.putIfAbsent(question.id(), question);
            if (previous != null) {
                throw new IllegalArgumentException("duplicate question id: " + question.id());
            }
        }
        this.byId = Map.copyOf(map);
    }

    /** Читает и валидирует набор; ошибка содержит путь и причину. */
    public static QuestionSet load(Path file) throws IOException {
        Objects.requireNonNull(file, "file");
        if (!Files.isRegularFile(file)) {
            throw new IOException("нет файла вопросов: " + file);
        }
        JsonNode root;
        try {
            root = MAPPER.readTree(file.toFile());
        } catch (IOException e) {
            throw new IOException("невалидный JSON в " + file + ": " + e.getMessage(), e);
        }
        if (root == null || !root.isObject()) {
            throw new IOException("набор вопросов должен быть JSON-объектом: " + file);
        }
        int schema = root.path("schema_version").asInt(0);
        if (schema != SCHEMA_VERSION) {
            throw new IOException("schema_version должен быть " + SCHEMA_VERSION
                    + ", получено " + schema + " (" + file + ")");
        }
        String datasetId = requireText(root, "id", file);
        boolean synthetic = root.path("synthetic").asBoolean(false);
        JsonNode corpus = root.path("corpus");
        String corpusName = text(corpus, "name");
        String corpusPathBase = text(corpus, "chunk_path_base");
        String defaultIndex = text(root, "default_index");
        JsonNode array = root.path("questions");
        if (!array.isArray() || array.isEmpty()) {
            throw new IOException("questions должен быть непустым массивом: " + file);
        }
        List<Question> questions = new ArrayList<>(array.size());
        for (int i = 0; i < array.size(); i++) {
            try {
                questions.add(parseQuestion(array.get(i)));
            } catch (IllegalArgumentException e) {
                throw new IOException("вопрос #" + (i + 1) + " в " + file + ": " + e.getMessage(), e);
            }
        }
        return new QuestionSet(file, schema, datasetId, synthetic,
                corpusName == null ? "" : corpusName,
                corpusPathBase == null ? "" : corpusPathBase,
                defaultIndex == null ? "" : defaultIndex,
                questions);
    }

    private static Question parseQuestion(JsonNode node) {
        if (node == null || !node.isObject()) {
            throw new IllegalArgumentException("вопрос должен быть JSON-объектом");
        }
        String id = requireText(node, "id", null);
        JsonNode factsNode = node.path("required_facts");
        List<String> facts = strings(factsNode, "required_facts");
        List<String> documents = strings(node.path("answer_documents"), "answer_documents");
        JsonNode locatorNode = node.path("locator");
        Question.Locator locator = new Question.Locator(
                requireText(locatorNode, "path", null),
                locatorNode.path("start_line").asInt(0),
                locatorNode.path("end_line").asInt(0));

        JsonNode goldNode = node.path("gold");
        if (!goldNode.isObject() || goldNode.isEmpty()) {
            throw new IllegalArgumentException(id + ": gold должен быть непустым объектом");
        }
        Map<String, Question.Gold> gold = new LinkedHashMap<>();
        goldNode.fields().forEachRemaining(entry -> {
            String key = entry.getKey();
            JsonNode value = entry.getValue();
            if (key.isBlank()) {
                throw new IllegalArgumentException(id + ": пустой ключ индекса в gold");
            }
            gold.put(key, new Question.Gold(
                    strings(value.path("chunk_ids"), "chunk_ids"),
                    strings(value.path("required_chunk_ids"), "required_chunk_ids")));
        });

        return new Question(id,
                requireText(node, "type", null),
                requireText(node, "difficulty", null),
                requireText(node, "question", null),
                requireText(node, "expected_answer", null),
                facts,
                documents,
                locator,
                gold,
                text(node, "source_check"));
    }

    private static List<String> strings(JsonNode node, String field) {
        if (!node.isArray()) {
            throw new IllegalArgumentException(field + " должен быть массивом");
        }
        List<String> values = new ArrayList<>(node.size());
        for (JsonNode item : node) {
            if (!item.isTextual() || item.asText().isBlank()) {
                throw new IllegalArgumentException(field + " должен содержать непустые строки");
            }
            values.add(item.asText());
        }
        if (values.isEmpty()) {
            throw new IllegalArgumentException(field + " не должен быть пустым");
        }
        return values;
    }

    private static String requireText(JsonNode node, String field, Path file) {
        String value = text(node, field);
        if (value == null || value.isBlank()) {
            throw new IllegalArgumentException("отсутствует обязательное поле " + field
                    + (file == null ? "" : " (" + file + ")"));
        }
        return value;
    }

    private static String text(JsonNode node, String field) {
        JsonNode value = node.get(field);
        return value == null || value.isNull() ? null : value.asText();
    }

    public Path source() {
        return source;
    }

    public int schemaVersion() {
        return schemaVersion;
    }

    public String datasetId() {
        return datasetId;
    }

    public boolean synthetic() {
        return synthetic;
    }

    public String corpusName() {
        return corpusName;
    }

    public String corpusPathBase() {
        return corpusPathBase;
    }

    public String defaultIndex() {
        return defaultIndex;
    }

    public List<Question> questions() {
        return questions;
    }

    public int size() {
        return questions.size();
    }

    public Question question(String id) {
        Question question = byId.get(id);
        if (question == null) {
            throw new IllegalArgumentException("нет вопроса с id=" + id + " в " + source);
        }
        return question;
    }

    /** Все ключи индексов, для которых в наборе есть gold. */
    public Set<String> indexKeys() {
        Set<String> keys = new LinkedHashSet<>();
        questions.forEach(question -> keys.addAll(question.gold().keySet()));
        return Set.copyOf(keys);
    }

    /** Проверяет, что каждый вопрос имеет gold для выбранного индекса. */
    public void requireGoldFor(String indexKey) {
        List<String> missing = new ArrayList<>();
        for (Question question : questions) {
            if (!question.gold().containsKey(indexKey)) {
                missing.add(question.id());
            }
        }
        if (!missing.isEmpty()) {
            throw new IllegalArgumentException("нет gold для индекса '" + indexKey
                    + "' у вопросов: " + missing + " (есть: " + indexKeys() + ")");
        }
    }
}
