package com.ilyalivingstone.aiadvent.day23.matrix;

import com.fasterxml.jackson.databind.JsonNode;
import com.ilyalivingstone.aiadvent.day23.retrieval.RetrievalParams;
import com.ilyalivingstone.aiadvent.day23.retrieval.Variant;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.regex.Pattern;

/**
 * Строгий разбор {@code POST /batch} (контракт, раздел 9.2).
 *
 * <p>Все нарушения схемы — {@code 400 invalid_request}; ошибки отдельных
 * элементов (например, отсутствующий rewritten query) сюда не относятся и
 * возвращаются в {@code items}.</p>
 */
public final class BatchRequestParser {

    public static final int SCHEMA_VERSION = 1;
    public static final int MAX_QUESTIONS = 10;
    public static final int MAX_QUERY_LENGTH = 4000;
    public static final int MAX_ID_LENGTH = 64;

    private static final Pattern HEX_ID = Pattern.compile("^[0-9a-f]{16}$");

    private BatchRequestParser() {
    }

    public static BatchRequest parse(JsonNode root, Set<String> availableIndexes)
            throws RequestException {
        if (root == null || !root.isObject()) {
            throw invalid("тело запроса должно быть JSON-объектом");
        }
        int schema = optionalInt(root, "schema_version", SCHEMA_VERSION);
        if (schema != SCHEMA_VERSION) {
            throw invalid("schema_version должен быть " + SCHEMA_VERSION + ", получено " + schema);
        }

        List<String> requestedIndexes = parseIndexes(root.path("indexes"), availableIndexes);
        List<Variant> variants = parseVariants(root.path("variants"));
        RetrievalParams params = parseParams(root.path("params"));
        List<BatchQuestion> questions = parseQuestions(root.path("questions"), requestedIndexes);
        Map<String, String> rewritten = parseRewritten(root.path("rewritten_queries"));

        return new BatchRequest(questions, requestedIndexes, variants, params, rewritten);
    }

    private static List<String> parseIndexes(JsonNode node, Set<String> available) throws RequestException {
        if (!node.isArray() || node.isEmpty()) {
            throw invalid("indexes должен быть непустым массивом");
        }
        Set<String> unique = new LinkedHashSet<>();
        for (JsonNode item : node) {
            if (!item.isTextual() || item.asText().isBlank()) {
                throw invalid("indexes должен содержать непустые строки");
            }
            String index = item.asText().trim();
            if (!available.contains(index)) {
                throw invalid("индекс '" + index + "' не открыт в сервисе (доступны: " + available + ")");
            }
            unique.add(index);
        }
        List<String> ordered = new ArrayList<>(unique);
        ordered.sort(Comparator
                .comparingInt((String index) -> switch (index) {
                    case "s1" -> 0;
                    case "s2" -> 1;
                    default -> 2;
                })
                .thenComparing(Comparator.naturalOrder()));
        return List.copyOf(ordered);
    }

    private static List<Variant> parseVariants(JsonNode node) throws RequestException {
        if (!node.isArray() || node.isEmpty()) {
            throw invalid("variants должен быть непустым массивом");
        }
        Set<Variant> unique = new LinkedHashSet<>();
        for (JsonNode item : node) {
            if (!item.isTextual()) {
                throw invalid("variants должен содержать строки");
            }
            Variant variant = Variant.fromId(item.asText());
            if (variant == null) {
                throw invalid("неизвестный вариант '" + item.asText() + "'");
            }
            unique.add(variant);
        }
        List<Variant> ordered = new ArrayList<>(unique);
        ordered.sort(Comparator.comparingInt(variant -> Variant.canonical().indexOf(variant)));
        return List.copyOf(ordered);
    }

    private static RetrievalParams parseParams(JsonNode node) throws RequestException {
        RetrievalParams defaults = RetrievalParams.defaults();
        if (node == null || node.isMissingNode() || node.isNull()) {
            return defaults;
        }
        if (!node.isObject()) {
            throw invalid("params должен быть JSON-объектом");
        }
        int candidatePool = optionalInt(node, "candidatePool", defaults.candidatePool());
        int preTopK = optionalInt(node, "preTopK", defaults.preTopK());
        int postTopK = optionalInt(node, "postTopK", defaults.postTopK());
        Double threshold = defaults.similarityThreshold();
        if (node.has("similarityThreshold")) {
            JsonNode value = node.get("similarityThreshold");
            if (value.isNull()) {
                threshold = null;
            } else if (value.isNumber()) {
                threshold = value.asDouble();
            } else {
                throw invalid("params.similarityThreshold должен быть числом или null");
            }
        }
        if (node.has("rrfK")) {
            JsonNode value = node.get("rrfK");
            if (!value.isIntegralNumber() || value.asInt() != RetrievalParams.RRF_K) {
                throw invalid("params.rrfK зафиксирован контрактом: " + RetrievalParams.RRF_K);
            }
        }
        try {
            return new RetrievalParams(candidatePool, preTopK, postTopK, threshold, RetrievalParams.RRF_K);
        } catch (IllegalArgumentException e) {
            throw invalid(e.getMessage());
        }
    }

    private static List<BatchQuestion> parseQuestions(JsonNode node, List<String> requestedIndexes)
            throws RequestException {
        if (!node.isArray() || node.isEmpty()) {
            throw invalid("questions должен быть непустым массивом");
        }
        if (node.size() > MAX_QUESTIONS) {
            throw invalid("questions: максимум " + MAX_QUESTIONS + " вопросов на batch, получено " + node.size());
        }
        Set<String> ids = new LinkedHashSet<>();
        List<BatchQuestion> questions = new ArrayList<>(node.size());
        for (int i = 0; i < node.size(); i++) {
            JsonNode item = node.get(i);
            if (!item.isObject()) {
                throw invalid("questions[" + i + "] должен быть JSON-объектом");
            }
            String id = requiredText(item, "id", "questions[" + i + "]");
            if (id.length() > MAX_ID_LENGTH) {
                throw invalid("questions[" + i + "].id длиннее " + MAX_ID_LENGTH + " символов");
            }
            if (!ids.add(id)) {
                throw invalid("duplicate question id: " + id);
            }
            String query = requiredText(item, "query", "questions[" + i + "]");
            if (query.length() > MAX_QUERY_LENGTH) {
                throw invalid("questions[" + i + "].query длиннее " + MAX_QUERY_LENGTH + " символов");
            }
            JsonNode goldNode = item.path("gold");
            if (!goldNode.isObject() || goldNode.isEmpty()) {
                throw invalid("questions[" + i + "].gold должен быть непустым объектом");
            }
            Map<String, BatchQuestion.Gold> gold = new LinkedHashMap<>();
            for (String index : requestedIndexes) {
                JsonNode indexGold = goldNode.get(index);
                if (indexGold == null || !indexGold.isObject()) {
                    throw invalid("questions[" + i + "].gold: нет gold для индекса '" + index + "'");
                }
                List<String> chunkIds = hexIds(indexGold.path("chunk_ids"),
                        "questions[" + i + "].gold." + index + ".chunk_ids");
                List<String> requiredIds = hexIds(indexGold.path("required_chunk_ids"),
                        "questions[" + i + "].gold." + index + ".required_chunk_ids");
                if (!chunkIds.containsAll(requiredIds)) {
                    throw invalid("questions[" + i + "].gold." + index
                            + ": required_chunk_ids должны быть подмножеством chunk_ids");
                }
                gold.put(index, new BatchQuestion.Gold(chunkIds, requiredIds));
            }
            questions.add(new BatchQuestion(id, query, gold));
        }
        return List.copyOf(questions);
    }

    private static Map<String, String> parseRewritten(JsonNode node) throws RequestException {
        if (node == null || node.isMissingNode() || node.isNull()) {
            return Map.of();
        }
        if (!node.isObject()) {
            throw invalid("rewritten_queries должен быть JSON-объектом");
        }
        Map<String, String> rewritten = new LinkedHashMap<>();
        var fields = node.fields();
        while (fields.hasNext()) {
            Map.Entry<String, JsonNode> entry = fields.next();
            String id = entry.getKey();
            JsonNode value = entry.getValue();
            if (!value.isTextual()) {
                throw invalid("rewritten_queries." + id + " должен быть строкой");
            }
            String query = value.asText();
            if (query.isBlank()) {
                continue;
            }
            if (query.length() > MAX_QUERY_LENGTH) {
                throw invalid("rewritten_queries." + id + " длиннее "
                        + MAX_QUERY_LENGTH + " символов");
            }
            rewritten.put(id, query);
        }
        return Map.copyOf(rewritten);
    }

    private static List<String> hexIds(JsonNode node, String field) throws RequestException {
        if (!node.isArray() || node.isEmpty()) {
            throw invalid(field + " должен быть непустым массивом");
        }
        List<String> ids = new ArrayList<>(node.size());
        for (JsonNode item : node) {
            if (!item.isTextual() || !HEX_ID.matcher(item.asText()).matches()) {
                throw invalid(field + ": chunk id должен быть 16 lowercase hex, получено '"
                        + item.asText() + "'");
            }
            if (ids.contains(item.asText())) {
                throw invalid(field + ": duplicate chunk id " + item.asText());
            }
            ids.add(item.asText());
        }
        return List.copyOf(ids);
    }

    private static int optionalInt(JsonNode object, String field, int fallback) throws RequestException {
        if (!object.has(field)) {
            return fallback;
        }
        JsonNode value = object.get(field);
        if (!value.isIntegralNumber() || !value.canConvertToInt()) {
            throw invalid(field + " должен быть целым числом");
        }
        return value.asInt();
    }

    private static String requiredText(JsonNode object, String field, String path) throws RequestException {
        JsonNode value = object.get(field);
        if (value == null || !value.isTextual() || value.asText().isBlank()) {
            throw invalid(path + "." + field + " должен быть непустой строкой");
        }
        return value.asText();
    }

    private static RequestException invalid(String message) {
        return new RequestException(400, "invalid_request", message);
    }
}
