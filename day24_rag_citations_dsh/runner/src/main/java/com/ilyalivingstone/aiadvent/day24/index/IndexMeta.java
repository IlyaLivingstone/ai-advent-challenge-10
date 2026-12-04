package com.ilyalivingstone.aiadvent.day24.index;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.SerializationFeature;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.TreeMap;

/**
 * Метаданные каталога индекса ({@code index-meta.json}).
 *
 * <p>Схема намеренно повторяет ключевые поля прежнего Python-прогона
 * ({@code chunks}, {@code indexedDocuments}, {@code dim}, {@code embedder},
 * {@code maxTokens}, {@code embeddingContext}) и добавляет generic-факты дня 21:
 * {@code strategy}, {@code sources}, {@code cacheKeyPrefix}, {@code chunksSha256}.
 * Имена полей — camelCase, как в существующих артефактах.</p>
 */
public record IndexMeta(
        int schemaVersion,
        String tool,
        String builtAt,
        String chunksFile,
        String chunksSha256,
        int chunks,
        int indexedDocuments,
        int embedded,
        int fromCache,
        int dim,
        String embedder,
        String embeddingContext,
        int maxTokens,
        int batchSize,
        String pooling,
        String normalize,
        String strategy,
        Map<String, Integer> sources,
        String cacheFile,
        String cacheSha256,
        String cacheKeyPrefix,
        String chunksCopy,
        String luceneVersion,
        long durationMs) {

    public static final int SCHEMA_VERSION = 1;
    public static final String TOOL = "java:index";
    public static final String POOLING = "cls";
    public static final String NORMALIZE = "l2";

    private static final ObjectMapper MAPPER = new ObjectMapper()
            .enable(SerializationFeature.ORDER_MAP_ENTRIES_BY_KEYS);

    public static IndexMeta read(Path indexDir) throws IOException {
        return readFile(IndexFiles.meta(indexDir));
    }

    public static IndexMeta readFile(Path file) throws IOException {
        if (!Files.isRegularFile(file)) {
            throw new IOException("нет метаданных индекса: " + file);
        }
        JsonNode node = MAPPER.readTree(file.toFile());
        Map<String, Integer> sources = new TreeMap<>();
        JsonNode sourcesNode = node.path("sources");
        if (sourcesNode.isObject()) {
            sourcesNode.fields().forEachRemaining(entry -> sources.put(entry.getKey(), entry.getValue().asInt()));
        }
        return new IndexMeta(
                node.path("schemaVersion").asInt(SCHEMA_VERSION),
                node.path("tool").asText(TOOL),
                text(node, "builtAt"),
                text(node, "chunksFile"),
                text(node, "chunksSha256"),
                node.path("chunks").asInt(0),
                node.path("indexedDocuments").asInt(0),
                node.path("embedded").asInt(0),
                node.path("fromCache").asInt(0),
                node.path("dim").asInt(0),
                text(node, "embedder"),
                text(node, "embeddingContext"),
                node.path("maxTokens").asInt(0),
                node.path("batchSize").asInt(0),
                text(node, "pooling"),
                text(node, "normalize"),
                text(node, "strategy"),
                Map.copyOf(sources),
                text(node, "cacheFile"),
                text(node, "cacheSha256"),
                text(node, "cacheKeyPrefix"),
                text(node, "chunksCopy"),
                text(node, "luceneVersion"),
                node.path("durationMs").asLong(0));
    }

    /** Пишет {@code index-meta.json} с детерминированным порядком полей. */
    public void write(Path indexDir) throws IOException {
        Path file = IndexFiles.meta(indexDir);
        Path parent = file.toAbsolutePath().getParent();
        if (parent != null) {
            Files.createDirectories(parent);
        }
        MAPPER.writerWithDefaultPrettyPrinter().writeValue(file.toFile(), toMap());
    }

    public Map<String, Object> toMap() {
        Map<String, Object> map = new LinkedHashMap<>();
        map.put("schemaVersion", schemaVersion);
        map.put("tool", tool);
        map.put("builtAt", builtAt);
        map.put("chunksFile", chunksFile);
        map.put("chunksSha256", chunksSha256);
        map.put("chunks", chunks);
        map.put("indexedDocuments", indexedDocuments);
        map.put("embedded", embedded);
        map.put("fromCache", fromCache);
        map.put("dim", dim);
        map.put("embedder", embedder);
        map.put("embeddingContext", embeddingContext);
        map.put("maxTokens", maxTokens);
        map.put("batchSize", batchSize);
        map.put("pooling", pooling);
        map.put("normalize", normalize);
        map.put("strategy", strategy);
        map.put("sources", sources);
        map.put("cacheFile", cacheFile);
        map.put("cacheSha256", cacheSha256);
        map.put("cacheKeyPrefix", cacheKeyPrefix);
        map.put("chunksCopy", chunksCopy);
        map.put("luceneVersion", luceneVersion);
        map.put("durationMs", durationMs);
        return map;
    }

    /** Метаданные без пересчёта: служебный метод для verify/export. */
    public boolean hasEmbeddings() {
        return dim > 0 && embedder != null;
    }

    private static String text(JsonNode node, String field) {
        JsonNode value = node.get(field);
        return value == null || value.isNull() ? null : value.asText();
    }
}
