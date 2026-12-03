package com.ilyalivingstone.aiadvent.day23.testutil;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.ilyalivingstone.aiadvent.day23.retrieval.RetrievalParams;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/** Синтетические вопросы и JSON-запросы для offline-тестов Day 23. */
public final class SyntheticQuestions {

    public static final ObjectMapper MAPPER = new ObjectMapper();

    public static final String S01 = "s01";
    public static final String S02 = "s02";
    public static final String S03 = "s03";
    public static final String S01_QUERY = "fixture corpus keeps raw evidence 14 days";
    public static final String S02_QUERY = "retrieval returns top-5 chunks and cites sources";
    public static final String S03_QUERY = "failure policy retrieval_miss generation_miss";

    private SyntheticQuestions() {
    }

    /** Вопрос + gold одного индекса; chunk_ids == required для простоты. */
    public record Q(String id, String query, List<String> goldIds, List<String> requiredIds) {

        public Q {
            goldIds = List.copyOf(goldIds);
            requiredIds = List.copyOf(requiredIds);
        }
    }

    public static List<Q> all() {
        return List.of(
                new Q(S01, S01_QUERY, List.of("0000000000000002"), List.of("0000000000000002")),
                new Q(S02, S02_QUERY, List.of("0000000000000004"), List.of("0000000000000004")),
                new Q(S03, S03_QUERY, List.of("0000000000000005"), List.of("0000000000000005")));
    }

    /** Один вопрос с пустым gold по другим индексам не нужен: parser требует запрошенные. */
    public static ObjectNode question(Q q, List<String> indexes) {
        ObjectNode node = MAPPER.createObjectNode();
        node.put("id", q.id());
        node.put("query", q.query());
        ObjectNode gold = node.putObject("gold");
        for (String index : indexes) {
            ObjectNode item = gold.putObject(index);
            ArrayNode chunks = item.putArray("chunk_ids");
            q.goldIds().forEach(chunks::add);
            ArrayNode required = item.putArray("required_chunk_ids");
            q.requiredIds().forEach(required::add);
        }
        return node;
    }

    public static ObjectNode batchRequest(List<Q> questions, List<String> indexes,
                                          List<String> variants, RetrievalParams params) {
        return batchRequest(questions, indexes, variants, params, Map.of());
    }

    public static ObjectNode batchRequest(List<Q> questions, List<String> indexes,
                                          List<String> variants, RetrievalParams params,
                                          Map<String, String> rewritten) {
        ObjectNode root = MAPPER.createObjectNode();
        root.put("schema_version", 1);
        ArrayNode questionArray = root.putArray("questions");
        for (Q question : questions) {
            questionArray.add(question(question, indexes));
        }
        ArrayNode indexArray = root.putArray("indexes");
        indexes.forEach(indexArray::add);
        ArrayNode variantArray = root.putArray("variants");
        variants.forEach(variantArray::add);
        root.set("params", params(params));
        if (rewritten != null && !rewritten.isEmpty()) {
            ObjectNode rewrittenNode = root.putObject("rewritten_queries");
            rewritten.forEach(rewrittenNode::put);
        }
        return root;
    }

    public static ObjectNode params(RetrievalParams value) {
        ObjectNode params = MAPPER.createObjectNode();
        params.put("candidatePool", value.candidatePool());
        params.put("preTopK", value.preTopK());
        params.put("postTopK", value.postTopK());
        if (value.similarityThreshold() == null) {
            params.putNull("similarityThreshold");
        } else {
            params.put("similarityThreshold", value.similarityThreshold());
        }
        return params;
    }

    public static Map<String, String> rewrites() {
        Map<String, String> rewritten = new LinkedHashMap<>();
        rewritten.put(S01, "fixture corpus retention 14 days evidence");
        rewritten.put(S02, "retrieval top-5 chunks numbered sources [n]");
        rewritten.put(S03, "retrieval_miss top-k generation_miss wrong answer");
        return Map.copyOf(rewritten);
    }
}
