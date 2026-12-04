package com.ilyalivingstone.aiadvent.day24.service;

import com.fasterxml.jackson.databind.JsonNode;
import com.ilyalivingstone.aiadvent.day24.citation.CitationLimits;
import com.ilyalivingstone.aiadvent.day24.citation.ContextEvidence;
import com.ilyalivingstone.aiadvent.day24.retrieval.IndexInfo;
import com.ilyalivingstone.aiadvent.day24.retrieval.RetrievalException;
import com.ilyalivingstone.aiadvent.day24.retrieval.RetrievalHit;
import com.ilyalivingstone.aiadvent.day24.retrieval.VectorRetriever;

import java.time.Instant;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Сервис Day 24 над уже открытыми индексами.
 *
 * <p>Только vector retrieval, exact context и weak-context evidence. Literal
 * verification structured answer выполняется Host'ом (контракт §9), а не
 * Java. Никаких LLM, сети, gold/trap-полей, batch и матрицы; текст чанков
 * живёт в памяти и сериализуется только в {@code POST /context}. Gold-код
 * retrieval не читает.</p>
 */
public final class CitationService {

    public static final String SERVICE_NAME = "day24-citations-retrieval";
    public static final String SCORE_SEMANTICS = "lucene-cosine";
    public static final int SCHEMA_VERSION = 1;

    private static final int MAX_QUERY_LENGTH = 4000;

    private final List<VectorRetriever> retrievers;
    private final Map<String, VectorRetriever> byId;
    private final List<IndexInfo> indexInfos;

    public CitationService(List<VectorRetriever> retrievers) {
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
        String query = requiredQuery(request);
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
     * Ручной контекст для генерации/цитат: ровно topK чанков с текстом и
     * evidence слабого контекста по max vector similarity.
     */
    public ContextResult context(JsonNode request) throws RequestException {
        requireObject(request);
        optionalSchemaVersion(request);
        String index = requiredText(request, "index");
        String query = requiredQuery(request);
        int topK = optionalInt(request, "top_k", VectorRetriever.DEFAULT_TOP_K);
        requireTopK(topK);
        double abstainThreshold = optionalThreshold(request);
        VectorRetriever retriever = requireIndex(index);
        requireCosine(retriever);

        long started = System.nanoTime();
        try {
            List<RetrievalHit> hits = retriever.knn(query, topK);
            ContextEvidence evidence = ContextEvidence.of(hits, abstainThreshold);
            return new ContextResult(Instant.now(), retriever.info(), topK, evidence, hits,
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

    private static double optionalThreshold(JsonNode request) throws RequestException {
        JsonNode value = request.get("abstain_threshold");
        if (value == null) {
            return CitationLimits.DEFAULT_ABSTAIN_THRESHOLD;
        }
        if (value.isNull() || !value.isNumber()) {
            throw invalid("abstain_threshold должен быть числом в [0,1]");
        }
        double threshold = value.asDouble();
        if (!Double.isFinite(threshold) || threshold < 0.0 || threshold > 1.0) {
            throw invalid("abstain_threshold должен быть числом в [0,1]");
        }
        return threshold;
    }

    private static String requiredQuery(JsonNode request) throws RequestException {
        String query = requiredText(request, "query");
        if (query.length() > MAX_QUERY_LENGTH) {
            throw invalid("query длиннее " + MAX_QUERY_LENGTH + " символов");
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
