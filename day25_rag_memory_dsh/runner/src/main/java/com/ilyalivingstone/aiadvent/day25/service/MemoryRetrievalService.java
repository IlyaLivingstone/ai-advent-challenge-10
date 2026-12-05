package com.ilyalivingstone.aiadvent.day25.service;

import com.fasterxml.jackson.databind.JsonNode;
import com.ilyalivingstone.aiadvent.day25.retrieval.ContextSimilarity;
import com.ilyalivingstone.aiadvent.day25.retrieval.IndexInfo;
import com.ilyalivingstone.aiadvent.day25.retrieval.RetrievalException;
import com.ilyalivingstone.aiadvent.day25.retrieval.RetrievalHit;
import com.ilyalivingstone.aiadvent.day25.retrieval.VectorRetriever;

import java.time.Instant;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Сервис Day 25 над уже открытыми индексами.
 *
 * <p>Только vector retrieval, exact context и raw/restored comparison.
 * Никаких LLM, сети, query restore/rewrite и чтения expected answers: Host
 * присылает готовые raw/restored строки и только chunk ids. Текст чанков
 * сериализуется единственным маршрутом {@code POST /context}.</p>
 */
public final class MemoryRetrievalService {

    public static final String SERVICE_NAME = "day25-memory-retrieval";
    public static final String SCORE_SEMANTICS = "lucene-cosine";
    public static final int SCHEMA_VERSION = 1;

    private static final int MAX_QUERY_LENGTH = 4000;

    private final List<VectorRetriever> retrievers;
    private final Map<String, VectorRetriever> byId;
    private final List<IndexInfo> indexInfos;

    public MemoryRetrievalService(List<VectorRetriever> retrievers) {
        if (retrievers == null || retrievers.isEmpty()) {
            throw new IllegalArgumentException("нужен хотя бы один открытый индекс");
        }
        this.retrievers = List.copyOf(retrievers);
        Map<String, VectorRetriever> map = new LinkedHashMap<>();
        List<IndexInfo> infos = new ArrayList<>(retrievers.size());
        for (VectorRetriever retriever : retrievers) {
            VectorRetriever previous = map.putIfAbsent(retriever.indexId(), retriever);
            if (previous != null) {
                throw new IllegalArgumentException("индекс '" + retriever.indexId() + "' открыт дважды");
            }
            infos.add(retriever.info());
        }
        this.byId = Map.copyOf(map);
        this.indexInfos = List.copyOf(infos);
    }

    public List<IndexInfo> indexInfos() {
        return indexInfos;
    }

    public List<String> availableIndexes() {
        return indexInfos.stream().map(IndexInfo::id).toList();
    }

    public String scoreSemantics() {
        return SCORE_SEMANTICS;
    }

    public List<VectorRetriever> retrievers() {
        return retrievers;
    }

    public boolean hasIndex(String index) {
        return index != null && byId.containsKey(index);
    }

    /** Диагностический поиск: те же hits, что /context, но без текста. */
    public SearchResult search(JsonNode request) throws RequestException {
        requireObject(request);
        optionalSchemaVersion(request);
        String index = requiredText(request, "index");
        String query = requiredQuery(request, "query");
        int topK = optionalInt(request, "top_k", VectorRetriever.DEFAULT_TOP_K);
        requireTopK(topK);
        VectorRetriever retriever = requireIndex(index);
        requireCosine(retriever);

        long started = System.nanoTime();
        try {
            List<RetrievalHit> hits = retriever.knn(query, topK);
            return new SearchResult(Instant.now(), retriever.info(), topK, hits,
                    elapsedMs(started));
        } catch (RetrievalException e) {
            throw mapRetrieval(e);
        }
    }

    /**
     * Контекст для агента: ровно topK чанков с точным текстом.
     * {@code contextSimilarity} — max vector_similarity, без threshold-фильтра.
     */
    public ContextResult context(JsonNode request) throws RequestException {
        requireObject(request);
        optionalSchemaVersion(request);
        String index = requiredText(request, "index");
        String query = requiredQuery(request, "query");
        int topK = optionalInt(request, "top_k", VectorRetriever.DEFAULT_TOP_K);
        requireTopK(topK);
        VectorRetriever retriever = requireIndex(index);
        requireCosine(retriever);

        long started = System.nanoTime();
        try {
            List<RetrievalHit> hits = retriever.knn(query, topK);
            return new ContextResult(Instant.now(), retriever.info(), topK,
                    ContextSimilarity.of(hits), hits, elapsedMs(started));
        } catch (RetrievalException e) {
            throw mapRetrieval(e);
        }
    }

    /**
     * Shadow-сравнение raw и restored: два kNN по одному индексу и topK,
     * gold hit/coverage/MRR по переданным ids. Текст чанков не возвращается.
     */
    public CompareResult compare(JsonNode request) throws RequestException {
        requireObject(request);
        optionalSchemaVersion(request);
        String index = requiredText(request, "index");
        String rawQuery = requiredQuery(request, "raw_query");
        String restoredQuery = requiredQuery(request, "restored_query");
        int topK = optionalInt(request, "top_k", VectorRetriever.DEFAULT_TOP_K);
        requireTopK(topK);
        List<String> requiredIds = optionalIds(request, "required_chunk_ids");
        List<String> goldIds = optionalIds(request, "chunk_ids");
        VectorRetriever retriever = requireIndex(index);
        requireCosine(retriever);

        long started = System.nanoTime();
        try {
            List<RetrievalHit> rawHits = retriever.knn(rawQuery, topK);
            List<RetrievalHit> restoredHits = retriever.knn(restoredQuery, topK);
            return new CompareResult(retriever.info(), topK,
                    CompareMetrics.evaluate(rawHits, topK, requiredIds, goldIds),
                    CompareMetrics.evaluate(restoredHits, topK, requiredIds, goldIds),
                    elapsedMs(started));
        } catch (RetrievalException e) {
            throw mapRetrieval(e);
        }
    }

    private VectorRetriever requireIndex(String index) throws RequestException {
        VectorRetriever retriever = byId.get(index);
        if (retriever == null) {
            throw new RequestException(400, "index_unknown",
                    "индекс '" + index + "' не открыт (доступны: " + byId.keySet() + ")");
        }
        return retriever;
    }

    private static void requireCosine(VectorRetriever retriever) throws RequestException {
        try {
            retriever.requireCosineSemantics();
        } catch (RetrievalException e) {
            throw new RequestException(409, "unsupported_index_similarity", e.getMessage());
        }
    }

    private static void requireTopK(int topK) throws RequestException {
        if (topK < VectorRetriever.MIN_TOP_K || topK > VectorRetriever.MAX_TOP_K) {
            throw invalid("top_k должен быть в диапазоне " + VectorRetriever.MIN_TOP_K + ".."
                    + VectorRetriever.MAX_TOP_K + ", получено " + topK);
        }
    }

    private static String requiredQuery(JsonNode request, String field) throws RequestException {
        String query = requiredText(request, field);
        if (query.length() > MAX_QUERY_LENGTH) {
            throw invalid(field + " длиннее " + MAX_QUERY_LENGTH + " символов");
        }
        return query;
    }

    private static String requiredText(JsonNode object, String field) throws RequestException {
        JsonNode value = object.get(field);
        if (value == null || !value.isTextual() || value.asText().isBlank()) {
            throw invalid(field + " должен быть непустой строкой");
        }
        return value.asText();
    }

    private static List<String> optionalIds(JsonNode request, String field)
            throws RequestException {
        JsonNode value = request.get(field);
        if (value == null || value.isNull()) {
            return List.of();
        }
        if (!value.isArray()) {
            throw invalid(field + " должен быть массивом строк chunk_id");
        }
        List<String> ids = new ArrayList<>();
        for (JsonNode element : value) {
            if (!element.isTextual() || element.asText().isBlank()) {
                throw invalid(field + " должен содержать только непустые строки chunk_id");
            }
            ids.add(element.asText());
        }
        return List.copyOf(ids);
    }

    private static int optionalInt(JsonNode object, String field, int fallback)
            throws RequestException {
        if (!object.has(field)) {
            return fallback;
        }
        JsonNode value = object.get(field);
        if (!value.isIntegralNumber() || !value.canConvertToInt()) {
            throw invalid(field + " должен быть целым числом");
        }
        return value.asInt();
    }

    private static void optionalSchemaVersion(JsonNode request) throws RequestException {
        if (!request.has("schema_version")) {
            return;
        }
        JsonNode value = request.get("schema_version");
        if (!value.isIntegralNumber() || value.asInt() != SCHEMA_VERSION) {
            throw invalid("schema_version должен быть " + SCHEMA_VERSION);
        }
    }

    private static void requireObject(JsonNode request) throws RequestException {
        if (request == null || !request.isObject()) {
            throw invalid("тело запроса должно быть JSON-объектом");
        }
    }

    private static RequestException mapRetrieval(RetrievalException e) {
        return switch (e.kind()) {
            case SIMILARITY -> new RequestException(409, "unsupported_index_similarity", e.getMessage());
            case QUERY -> invalid(e.getMessage());
            default -> new RequestException(500, "internal", "retrieval: " + e.getMessage());
        };
    }

    private static long elapsedMs(long startedNanos) {
        return (System.nanoTime() - startedNanos) / 1_000_000L;
    }

    private static RequestException invalid(String message) {
        return new RequestException(400, "invalid_request", message);
    }
}
