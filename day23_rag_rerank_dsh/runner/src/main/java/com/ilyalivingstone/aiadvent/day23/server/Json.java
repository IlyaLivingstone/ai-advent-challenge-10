package com.ilyalivingstone.aiadvent.day23.server;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.ilyalivingstone.aiadvent.day23.eval.Aggregate;
import com.ilyalivingstone.aiadvent.day23.eval.ItemResult;
import com.ilyalivingstone.aiadvent.day23.eval.RetrievalMetrics;
import com.ilyalivingstone.aiadvent.day23.matrix.BatchResult;
import com.ilyalivingstone.aiadvent.day23.matrix.ContextResult;
import com.ilyalivingstone.aiadvent.day23.matrix.IndexInfo;
import com.ilyalivingstone.aiadvent.day23.matrix.MatrixService;
import com.ilyalivingstone.aiadvent.day23.matrix.SearchResult;
import com.ilyalivingstone.aiadvent.day23.retrieval.RetrievalHit;
import com.ilyalivingstone.aiadvent.day23.retrieval.RetrievalParams;
import com.ilyalivingstone.aiadvent.day23.retrieval.Scores;

import java.util.List;

/**
 * Явные JSON-сериализаторы Java-сервиса (snake_case, schema_version=1).
 *
 * <p>Только {@link #context(ContextResult)} перечисляет
 * {@link RetrievalHit#text()}; остальные маршруты по-прежнему не возвращают
 * ни текст, ни title.</p>
 */
public final class Json {

    public static final ObjectMapper MAPPER = new ObjectMapper();

    private Json() {
    }

    public static ObjectNode health(MatrixService service) {
        ObjectNode root = MAPPER.createObjectNode();
        root.put("ok", true);
        root.put("schema_version", MatrixService.SCHEMA_VERSION);
        root.put("service", MatrixService.SERVICE_NAME);
        root.put("score_semantics", service.scoreSemantics());
        root.set("indexes", indexArray(service.indexInfos(), true));
        root.set("variants", textArray(service.variants()));
        return root;
    }

    public static ObjectNode ready(int port, List<IndexInfo> indexes) {
        ObjectNode root = MAPPER.createObjectNode();
        root.put("port", port);
        root.set("indexes", indexArray(indexes, true));
        root.put("score_semantics", MatrixService.SCORE_SEMANTICS);
        return root;
    }

    public static ObjectNode search(SearchResult result) {
        ObjectNode root = MAPPER.createObjectNode();
        root.put("ok", true);
        root.put("schema_version", MatrixService.SCHEMA_VERSION);
        root.put("generated_at", result.generatedAt().toString());
        root.set("index", indexObject(result.index(), true));
        ObjectNode params = root.putObject("params");
        params.put("top_k", result.topK());
        params.put("candidate_pool", result.params().candidatePool());
        putNullable(params, "similarity_threshold", result.params().similarityThreshold());
        root.put("duration_ms", result.durationMs());
        ArrayNode hits = root.putArray("hits");
        for (int i = 0; i < result.hits().size(); i++) {
            hit(hits.addObject(), i + 1, result.hits().get(i));
        }
        return root;
    }

    /** Единственный ответ API, содержащий текст чанков; запросы в него не копируются. */
    public static ObjectNode context(ContextResult result) {
        ObjectNode root = MAPPER.createObjectNode();
        root.put("ok", true);
        root.put("schema_version", MatrixService.SCHEMA_VERSION);
        root.put("generated_at", result.generatedAt().toString());
        ObjectNode index = root.putObject("index");
        index.put("id", result.index().id());
        index.put("strategy", result.index().strategy());
        root.put("variant", result.variant().id());
        root.put("rewritten", result.rewritten());
        itemParams(root.putObject("params"), result.params());
        root.put("duration_ms", result.durationMs());
        ArrayNode hits = root.putArray("hits");
        for (int i = 0; i < result.hits().size(); i++) {
            contextHit(hits.addObject(), i + 1, result.hits().get(i));
        }
        return root;
    }

    public static ObjectNode batch(BatchResult result) {
        ObjectNode root = MAPPER.createObjectNode();
        root.put("ok", true);
        root.put("schema_version", MatrixService.SCHEMA_VERSION);
        root.put("generated_at", result.generatedAt().toString());

        ObjectNode params = root.putObject("params");
        params.put("candidatePool", result.params().candidatePool());
        params.put("preTopK", result.params().preTopK());
        params.put("postTopK", result.params().postTopK());
        putNullable(params, "similarityThreshold", result.params().similarityThreshold());
        params.put("rrfK", result.params().rrfK());

        ArrayNode indexes = root.putArray("indexes");
        for (IndexInfo index : result.indexes()) {
            ObjectNode node = indexes.addObject();
            node.put("id", index.id());
            node.put("strategy", index.strategy());
            node.put("chunks", index.chunks());
        }

        ArrayNode items = root.putArray("items");
        for (ItemResult item : result.items()) {
            item(items.addObject(), item);
        }

        ArrayNode aggregates = root.putArray("aggregates");
        for (Aggregate aggregate : result.aggregates()) {
            aggregate(aggregates.addObject(), aggregate);
        }
        return root;
    }

    private static void item(ObjectNode node, ItemResult item) {
        node.put("question_id", item.questionId());
        node.put("index", item.index());
        node.put("variant", item.variant().id());
        node.put("status", item.ok() ? "ok" : "error");
        putNullable(node, "error_code", item.errorCode());
        node.put("rewritten", item.rewritten());
        putNullable(node, "query_hash", item.queryHash());
        itemParams(node.putObject("params"), item.params());
        ArrayNode returned = node.putArray("returned");
        for (int i = 0; i < item.returned().size(); i++) {
            hit(returned.addObject(), i + 1, item.returned().get(i));
        }
        node.put("filtered_out", item.filteredOut());
        if (item.ok()) {
            RetrievalMetrics.ItemMetrics metrics = item.metrics();
            node.set("required_ranks", intArray(metrics.requiredRanks()));
            node.put("first_required_rank", metrics.firstRequiredRank());
            node.put("hit_at_1", metrics.hitAt1());
            node.put("hit_at_3", metrics.hitAt3());
            node.put("hit_at_5", metrics.hitAt5());
            node.put("hit_at_post_top_k", metrics.hitAtPostTopK());
            node.put("coverage_at_1", metrics.coverageAt1());
            node.put("coverage_at_3", metrics.coverageAt3());
            node.put("coverage_at_5", metrics.coverageAt5());
            node.put("coverage_at_post_top_k", metrics.coverageAtPostTopK());
            node.put("noise_count", metrics.noiseCount());
            node.put("noise_ratio", Scores.round6(metrics.noiseRatio()));
            node.put("mrr_contribution", Scores.round6(metrics.mrrContribution()));
        }
        node.put("duration_ms", item.durationMs());
    }

    private static void aggregate(ObjectNode node, Aggregate aggregate) {
        node.put("variant", aggregate.variant());
        node.put("index", aggregate.index());
        node.put("strategy", aggregate.strategy());
        node.put("planned", aggregate.planned());
        node.put("evaluated", aggregate.evaluated());
        node.put("errors", aggregate.errors());
        node.put("hit_at_1", aggregate.hitAt1());
        node.put("hit_at_3", aggregate.hitAt3());
        node.put("hit_at_5", aggregate.hitAt5());
        node.put("hit_at_post_top_k", aggregate.hitAtPostTopK());
        node.put("coverage_at_1", aggregate.coverageAt1());
        node.put("coverage_at_3", aggregate.coverageAt3());
        node.put("coverage_at_5", aggregate.coverageAt5());
        node.put("coverage_at_post_top_k", aggregate.coverageAtPostTopK());
        node.put("mrr_sum", aggregate.mrrSum());
        node.put("mrr", aggregate.mrr());
        node.put("noise_count_total", aggregate.noiseCountTotal());
        node.put("noise_ratio_mean", aggregate.noiseRatioMean());
        node.put("returned_total", aggregate.returnedTotal());
        node.put("returned_mean", aggregate.returnedMean());
        node.put("filtered_out_total", aggregate.filteredOutTotal());
        node.put("filtered_out_mean", aggregate.filteredOutMean());
        node.put("duration_ms_total", aggregate.durationMsTotal());
    }

    private static void hit(ObjectNode node, int rank, RetrievalHit hit) {
        node.put("rank", rank);
        node.put("chunk_id", hit.chunkId());
        node.put("file", hit.file());
        putNullable(node, "section", hit.section());
        node.put("lines", hit.lines());
        putNullable(node, "vector_score", hit.vectorScore());
        putNullable(node, "vector_similarity", hit.vectorSimilarity());
        putNullable(node, "bm25_rank", hit.bm25Rank());
        putNullable(node, "bm25_score", hit.bm25Score());
        putNullable(node, "rrf_score", hit.rrfScore());
        putNullable(node, "rerank_score", hit.rerankScore());
        node.put("passes_threshold", hit.passesThreshold());
    }

    private static void contextHit(ObjectNode node, int rank, RetrievalHit hit) {
        node.put("rank", rank);
        node.put("chunk_id", hit.chunkId());
        node.put("file", hit.file());
        putNullable(node, "section", hit.section());
        node.put("lines", hit.lines());
        ObjectNode scores = node.putObject("scores");
        putNullable(scores, "vector_score", hit.vectorScore());
        putNullable(scores, "vector_similarity", hit.vectorSimilarity());
        putNullable(scores, "bm25_rank", hit.bm25Rank());
        putNullable(scores, "bm25_score", hit.bm25Score());
        putNullable(scores, "rrf_score", hit.rrfScore());
        putNullable(scores, "rerank_score", hit.rerankScore());
        scores.put("passes_threshold", hit.passesThreshold());
        node.put("text", hit.text());
    }

    private static void itemParams(ObjectNode node, RetrievalParams params) {
        node.put("candidatePool", params.candidatePool());
        node.put("preTopK", params.preTopK());
        node.put("postTopK", params.postTopK());
        putNullable(node, "similarityThreshold", params.similarityThreshold());
    }

    private static ObjectNode indexObject(IndexInfo index, boolean withEmbedder) {
        ObjectNode node = MAPPER.createObjectNode();
        node.put("id", index.id());
        node.put("strategy", index.strategy());
        node.put("chunks", index.chunks());
        if (withEmbedder) {
            putNullable(node, "embedder", index.embedder());
            node.put("dim", index.dim());
            putNullable(node, "normalize", index.normalize());
        }
        return node;
    }

    private static ArrayNode indexArray(List<IndexInfo> indexes, boolean withEmbedder) {
        ArrayNode array = MAPPER.createArrayNode();
        for (IndexInfo index : indexes) {
            array.add(indexObject(index, withEmbedder));
        }
        return array;
    }

    private static ArrayNode textArray(List<String> values) {
        ArrayNode array = MAPPER.createArrayNode();
        values.forEach(array::add);
        return array;
    }

    private static ArrayNode intArray(List<Integer> values) {
        ArrayNode array = MAPPER.createArrayNode();
        values.forEach(array::add);
        return array;
    }

    private static void putNullable(ObjectNode node, String field, String value) {
        if (value == null) {
            node.putNull(field);
        } else {
            node.put(field, value);
        }
    }

    private static void putNullable(ObjectNode node, String field, Integer value) {
        if (value == null) {
            node.putNull(field);
        } else {
            node.put(field, value);
        }
    }

    private static void putNullable(ObjectNode node, String field, Double value) {
        if (value == null) {
            node.putNull(field);
        } else {
            node.put(field, value);
        }
    }

    /** Ошибка API: {@code ok:false}, объект {@code error} и плоские дубли кода. */
    public static ObjectNode error(String code, String message) {
        ObjectNode root = MAPPER.createObjectNode();
        root.put("ok", false);
        root.put("schema_version", MatrixService.SCHEMA_VERSION);
        ObjectNode error = root.putObject("error");
        error.put("code", code);
        error.put("message", message == null ? "unknown error" : message);
        root.put("error_code", code);
        root.put("message", message == null ? "unknown error" : message);
        return root;
    }
}
