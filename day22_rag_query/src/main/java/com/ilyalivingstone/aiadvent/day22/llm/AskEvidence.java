package com.ilyalivingstone.aiadvent.day22.llm;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.ilyalivingstone.aiadvent.day22.retrieval.SearchHit;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Objects;

/**
 * Writes raw {@code ask} evidence. The output embeds prompts, retrieved
 * metadata and the answer, so callers must place it under a git-ignored path
 * ({@code data/raw/**} or {@code reports/raw/**}); the API key is never part
 * of the evidence.
 */
public final class AskEvidence {

    public static final int SCHEMA_VERSION = 1;

    private static final ObjectMapper MAPPER = new ObjectMapper();

    private AskEvidence() {
    }

    public static void write(Path out, AskResult result, LlmSettings settings) throws IOException {
        Objects.requireNonNull(out, "out");
        Objects.requireNonNull(result, "result");
        Objects.requireNonNull(settings, "settings");
        ObjectNode root = MAPPER.createObjectNode();
        root.put("schema_version", SCHEMA_VERSION);
        root.put("command", "ask");
        putNullable(root, "question_id", result.questionId());
        root.put("mode", result.mode().cliValue());
        root.put("question", result.question());
        root.put("index", result.indexId());
        root.put("top_k", result.topK());
        root.put("retrieval_latency_ms", result.retrievalMs());
        root.put("model", result.model());
        root.put("llm", result.llmName());
        root.put("response_model", result.response().model());
        root.put("temperature", settings.temperature());
        root.put("max_tokens", settings.maxTokens());
        root.put("context_chars", settings.contextChars());
        root.put("prompt_sha256", result.prompt().sha256());
        root.put("system_prompt", result.prompt().system());
        root.put("user_prompt", result.prompt().user());

        ArrayNode retrieved = root.putArray("retrieved");
        ArrayNode retrievedIds = root.putArray("retrieved_ids");
        for (SearchHit hit : result.hits()) {
            retrievedIds.add(hit.chunkId());
            retrieved.add(retrievedNode(hit));
        }

        root.put("answer", result.response().text());
        ArrayNode citations = root.putArray("citations");
        result.response().citedNumbers().forEach(citations::add);
        root.put("citations_count", result.response().citedNumbers().size());
        putNullable(root, "finish_reason", result.response().finishReason());
        root.put("latency_ms", result.response().latencyMs());
        ObjectNode usage = root.putObject("usage");
        putNullable(usage, "prompt_tokens", result.response().promptTokens());
        putNullable(usage, "completion_tokens", result.response().completionTokens());
        root.put("llm_name", result.llmName());
        write(out, root);
    }

    /** Writes a safe error record; no response body, headers or question text. */
    public static void writeError(Path out, String questionId, RagMode mode, String model, LlmException error)
            throws IOException {
        Objects.requireNonNull(out, "out");
        Objects.requireNonNull(error, "error");
        ObjectNode root = MAPPER.createObjectNode();
        root.put("schema_version", SCHEMA_VERSION);
        root.put("command", "ask");
        putNullable(root, "question_id", questionId);
        putNullable(root, "mode", mode == null ? null : mode.cliValue());
        root.put("model", model);
        ObjectNode errorNode = root.putObject("error");
        errorNode.put("kind", error.kind().name());
        errorNode.put("status", error.status());
        putNullable(errorNode, "request_id", error.requestId());
        errorNode.put("message", error.getMessage());
        write(out, root);
    }

    private static ObjectNode retrievedNode(SearchHit hit) {
        ObjectNode node = MAPPER.createObjectNode();
        node.put("chunk_id", hit.chunkId());
        node.put("source", hit.source());
        node.put("title", hit.title());
        node.put("file", hit.file());
        node.put("section", hit.section());
        node.put("start_line", hit.startLine());
        node.put("end_line", hit.endLine());
        node.put("lines", hit.lines());
        node.put("synthetic", hit.synthetic());
        putNullable(node, "bm25_rank", hit.bm25Rank());
        putNullable(node, "bm25_score", hit.bm25Score());
        putNullable(node, "vector_rank", hit.vectorRank());
        putNullable(node, "vector_score", hit.vectorScore());
        node.put("rrf_score", hit.rrfScore());
        return node;
    }

    private static void write(Path out, JsonNode root) throws IOException {
        Path parent = out.toAbsolutePath().normalize().getParent();
        if (parent != null) {
            Files.createDirectories(parent);
        }
        String json = MAPPER.writerWithDefaultPrettyPrinter().writeValueAsString(root) + "\n";
        Files.writeString(out, json, StandardCharsets.UTF_8);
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
}
