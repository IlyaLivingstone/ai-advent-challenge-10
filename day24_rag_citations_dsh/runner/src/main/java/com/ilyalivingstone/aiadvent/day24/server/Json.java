package com.ilyalivingstone.aiadvent.day24.server;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.ilyalivingstone.aiadvent.day24.retrieval.IndexInfo;
import com.ilyalivingstone.aiadvent.day24.retrieval.RetrievalHit;
import com.ilyalivingstone.aiadvent.day24.service.CitationService;
import com.ilyalivingstone.aiadvent.day24.service.ContextResult;
import com.ilyalivingstone.aiadvent.day24.service.SearchResult;

import java.util.List;

/**
 * Явные JSON-сериализаторы Java-сервиса Day 24 (snake_case, schema_version=1).
 *
 * <p>Только {@link #context(ContextResult)} перечисляет
 * {@link RetrievalHit#text()}. {@code /search} и technical summary текст
 * чанков не возвращают; ошибки не эхо-цитируют запрос.</p>
 */
public final class Json {

    public static final ObjectMapper MAPPER = new ObjectMapper();

    private Json() {
    }

    public static ObjectNode health(CitationService service) {
        ObjectNode root = MAPPER.createObjectNode();
        root.put("ok", true);
        root.put("schema_version", CitationService.SCHEMA_VERSION);
        root.put("service", CitationService.SERVICE_NAME);
        root.put("score_semantics", service.scoreSemantics());
        root.set("indexes", indexArray(service.indexInfos()));
        return root;
    }

    public static ObjectNode ready(int port, List<IndexInfo> indexes) {
        ObjectNode root = MAPPER.createObjectNode();
        root.put("port", port);
        root.set("indexes", indexArray(indexes));
        root.put("score_semantics", CitationService.SCORE_SEMANTICS);
        return root;
    }

    public static ObjectNode search(SearchResult result) {
        ObjectNode root = base(result.generatedAt().toString(), result.index());
        ObjectNode params = root.putObject("params");
        params.put("top_k", result.topK());
        root.put("duration_ms", result.durationMs());
        ArrayNode hits = root.putArray("hits");
        for (int i = 0; i < result.hits().size(); i++) {
            hit(hits.addObject(), i + 1, result.hits().get(i), false);
        }
        return root;
    }

    /** Единственный ответ API, содержащий текст чанков. */
    public static ObjectNode context(ContextResult result) {
        ObjectNode root = base(result.generatedAt().toString(), result.index());
        ObjectNode params = root.putObject("params");
        params.put("top_k", result.topK());
        params.put("abstain_threshold", result.evidence().abstainThreshold());
        root.put("context_similarity", result.evidence().contextSimilarity());
        root.put("abstain_evidence", result.evidence().abstainEvidence());
        root.put("duration_ms", result.durationMs());
        ArrayNode hits = root.putArray("hits");
        for (int i = 0; i < result.hits().size(); i++) {
            hit(hits.addObject(), i + 1, result.hits().get(i), true);
        }
        return root;
    }

    private static ObjectNode base(String generatedAt, IndexInfo index) {
        ObjectNode root = MAPPER.createObjectNode();
        root.put("ok", true);
        root.put("schema_version", CitationService.SCHEMA_VERSION);
        root.put("generated_at", generatedAt);
        ObjectNode indexNode = root.putObject("index");
        indexNode.put("id", index.id());
        indexNode.put("chunks", index.chunks());
        indexNode.put("strategy", index.strategy());
        return root;
    }

    private static void hit(ObjectNode node, int rank, RetrievalHit hit, boolean withText) {
        node.put("rank", rank);
        node.put("chunk_id", hit.chunkId());
        node.put("file", hit.file());
        putNullable(node, "section", hit.section());
        node.put("lines", hit.lines());
        node.put("vector_score", hit.vectorScore());
        node.put("vector_similarity", hit.vectorSimilarity());
        if (withText) {
            node.put("text", hit.text());
        }
    }

    private static ArrayNode indexArray(List<IndexInfo> indexes) {
        ArrayNode array = MAPPER.createArrayNode();
        for (IndexInfo index : indexes) {
            ObjectNode node = array.addObject();
            node.put("id", index.id());
            node.put("chunks", index.chunks());
            node.put("strategy", index.strategy());
            putNullable(node, "embedder", index.embedder());
            node.put("dim", index.dim());
            putNullable(node, "normalize", index.normalize());
        }
        return array;
    }

    private static void putNullable(ObjectNode node, String field, String value) {
        if (value == null) {
            node.putNull(field);
        } else {
            node.put(field, value);
        }
    }

    /** Ошибка API: {@code ok:false}, объект {@code error} и плоские дубли кода. */
    public static ObjectNode error(String code, String message) {
        String text = message == null ? "unknown error" : message;
        ObjectNode root = MAPPER.createObjectNode();
        root.put("ok", false);
        root.put("schema_version", CitationService.SCHEMA_VERSION);
        ObjectNode error = root.putObject("error");
        error.put("code", code);
        error.put("message", text);
        root.put("error_code", code);
        root.put("message", text);
        return root;
    }
}
