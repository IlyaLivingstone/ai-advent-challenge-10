package com.ilyalivingstone.aiadvent.day23.matrix;

import com.fasterxml.jackson.databind.JsonNode;
import com.ilyalivingstone.aiadvent.day23.eval.Aggregate;
import com.ilyalivingstone.aiadvent.day23.eval.ItemResult;
import com.ilyalivingstone.aiadvent.day23.eval.RetrievalMetrics;
import com.ilyalivingstone.aiadvent.day23.io.Hashes;
import com.ilyalivingstone.aiadvent.day23.retrieval.IndexRetriever;
import com.ilyalivingstone.aiadvent.day23.retrieval.RetrievalException;
import com.ilyalivingstone.aiadvent.day23.retrieval.RetrievalHit;
import com.ilyalivingstone.aiadvent.day23.retrieval.RetrievalParams;
import com.ilyalivingstone.aiadvent.day23.retrieval.Variant;
import com.ilyalivingstone.aiadvent.day23.retrieval.VariantEngine;
import com.ilyalivingstone.aiadvent.day23.retrieval.VariantRun;

import java.time.Instant;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;

/**
 * Матрица Day 23: 10 вопросов × варианты × индексы.
 *
 * <p>Сервис держит открытые индексы и выполняет batch без запуска JVM на
 * каждый вопрос. Ошибка одного элемента не роняет batch; LLM не вызывается
 * ни для одного варианта (V4 получает готовый rewritten query в запросе).</p>
 */
public final class MatrixService {

    public static final String SERVICE_NAME = "day23-rerank-retrieval";
    public static final String SCORE_SEMANTICS = "lucene-cosine";
    public static final int SCHEMA_VERSION = 1;

    private static final int MAX_QUERY_LENGTH = 4000;

    private final List<IndexRetriever> retrievers;
    private final Map<String, IndexRetriever> byId;
    private final List<IndexInfo> indexInfos;

    public MatrixService(List<IndexRetriever> retrievers) {
        if (retrievers == null || retrievers.isEmpty()) {
            throw new IllegalArgumentException("нужен хотя бы один открытый индекс");
        }
        this.retrievers = List.copyOf(retrievers);
        Map<String, IndexRetriever> map = new LinkedHashMap<>();
        List<IndexInfo> infos = new ArrayList<>(retrievers.size());
        for (IndexRetriever retriever : retrievers) {
            IndexRetriever previous = map.putIfAbsent(retriever.indexId(), retriever);
            if (previous != null) {
                throw new IllegalArgumentException("индекс '" + retriever.indexId() + "' открыт дважды");
            }
            infos.add(IndexInfo.of(retriever));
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

    /** Канонический порядок вариантов Day 23. */
    public List<String> variants() {
        return Variant.canonical().stream().map(Variant::id).toList();
    }

    public String scoreSemantics() {
        return SCORE_SEMANTICS;
    }

    /** Полный batch: разбор, проверка индексов, элементы, агрегаты. */
    public BatchResult batch(JsonNode request) throws RequestException {
        BatchRequest parsed = BatchRequestParser.parse(request, byId.keySet());

        for (String index : parsed.indexes()) {
            try {
                byId.get(index).requireCosineSemantics();
            } catch (RetrievalException e) {
                if (e.kind() == RetrievalException.Kind.SIMILARITY) {
                    throw new RequestException(409, "unsupported_index_similarity", e.getMessage());
                }
                throw new RequestException(400, "index_unknown", e.getMessage());
            }
        }

        Map<String, VariantEngine> engines = new LinkedHashMap<>();
        for (String index : parsed.indexes()) {
            engines.put(index, new VariantEngine(byId.get(index), parsed.params()));
        }

        List<ItemResult> items = new ArrayList<>(
                parsed.questions().size() * parsed.indexes().size() * parsed.variants().size());
        for (BatchQuestion question : parsed.questions()) {
            for (String index : parsed.indexes()) {
                for (Variant variant : parsed.variants()) {
                    items.add(runItem(question, index, variant, parsed, engines.get(index)));
                }
            }
        }

        List<Aggregate> aggregates = new ArrayList<>(
                parsed.indexes().size() * parsed.variants().size());
        for (String index : parsed.indexes()) {
            String strategy = byId.get(index).meta().strategy();
            for (Variant variant : parsed.variants()) {
                aggregates.add(Aggregate.of(variant, index, strategy,
                        parsed.questions().size(), items));
            }
        }

        List<IndexInfo> requestedInfos = parsed.indexes().stream()
                .map(index -> IndexInfo.of(byId.get(index)))
                .toList();
        return new BatchResult(Instant.now(), parsed.params(), requestedInfos,
                items, aggregates);
    }

    private ItemResult runItem(BatchQuestion question, String index, Variant variant,
                               BatchRequest request, VariantEngine engine) {
        long started = System.nanoTime();
        boolean rewritten = variant.needsRewrittenQuery();
        String effective = rewritten
                ? request.rewrittenQueries().get(question.id())
                : question.query();
        if (rewritten && (effective == null || effective.isBlank())) {
            return ItemResult.error(question.id(), index, variant, "rewrite_missing",
                    true, null, request.params(), elapsedMs(started));
        }
        String queryHash = Hashes.queryHash(effective);
        try {
            VariantRun run = engine.run(variant, effective);
            List<String> returnedIds = new ArrayList<>(run.hits().size());
            for (RetrievalHit hit : run.hits()) {
                returnedIds.add(hit.chunkId());
            }
            BatchQuestion.Gold gold = question.goldFor(index);
            RetrievalMetrics.ItemMetrics metrics = RetrievalMetrics.evaluate(
                    returnedIds, gold.requiredChunkIds(), gold.chunkIds(),
                    request.params().postTopK());
            return new ItemResult(question.id(), index, variant, null, rewritten, queryHash,
                    request.params(), run.hits(), metrics, run.filteredOut(), elapsedMs(started));
        } catch (RetrievalException e) {
            String code = e.kind() == RetrievalException.Kind.QUERY
                    ? "query_invalid"
                    : "index_error";
            return ItemResult.error(question.id(), index, variant, code, rewritten, queryHash,
                    request.params(), elapsedMs(started));
        } catch (RuntimeException e) {
            return ItemResult.error(question.id(), index, variant, "internal", rewritten,
                    queryHash, request.params(), elapsedMs(started));
        }
    }

    /** Диагностический search по пайплайну {@code vector}. */
    public SearchResult search(JsonNode request) throws RequestException {
        if (request == null || !request.isObject()) {
            throw invalid("тело запроса должно быть JSON-объектом");
        }
        String index = requiredText(request, "index");
        IndexRetriever retriever = requireIndex(index);
        String query = requiredText(request, "query");
        if (query.length() > MAX_QUERY_LENGTH) {
            throw invalid("query длиннее " + MAX_QUERY_LENGTH + " символов");
        }
        int topK = optionalInt(request, "top_k", 5);
        if (topK < 1 || topK > RetrievalParams.MAX_SEARCH_TOP_K) {
            throw invalid("top_k должен быть в диапазоне 1.." + RetrievalParams.MAX_SEARCH_TOP_K
                    + ", получено " + topK);
        }
        Double threshold = null;
        if (request.has("similarity_threshold")) {
            JsonNode value = request.get("similarity_threshold");
            if (value.isNumber()) {
                threshold = value.asDouble();
            } else if (!value.isNull()) {
                throw invalid("similarity_threshold должен быть числом или null");
            }
            if (threshold != null && (!Double.isFinite(threshold)
                    || threshold < 0.0 || threshold > 1.0)) {
                throw invalid("similarity_threshold должен быть в [0,1]");
            }
        }

        try {
            retriever.requireCosineSemantics();
        } catch (RetrievalException e) {
            if (e.kind() == RetrievalException.Kind.SIMILARITY) {
                throw new RequestException(409, "unsupported_index_similarity", e.getMessage());
            }
            throw invalid(e.getMessage());
        }

        RetrievalParams params = RetrievalParams.forSearch(topK, threshold);
        VariantEngine engine = new VariantEngine(retriever, params);
        long started = System.nanoTime();
        try {
            VariantRun run = engine.run(Variant.VECTOR, query);
            long durationMs = elapsedMs(started);
            return new SearchResult(Instant.now(), IndexInfo.of(retriever), params, topK,
                    run.hits(), durationMs);
        } catch (RetrievalException e) {
            throw invalid(e.getMessage());
        }
    }

    /** Ручной retrieval одного вопроса без gold; текст возвращает только этот маршрут. */
    public ContextResult context(JsonNode request) throws RequestException {
        if (request == null || !request.isObject()) {
            throw invalid("тело запроса должно быть JSON-объектом");
        }
        int schemaVersion = requiredInt(request, "schema_version");
        if (schemaVersion != SCHEMA_VERSION) {
            throw invalid("schema_version должен быть " + SCHEMA_VERSION
                    + ", получено " + schemaVersion);
        }
        String query = requiredText(request, "query");
        if (query.length() > MAX_QUERY_LENGTH) {
            throw invalid("query длиннее " + MAX_QUERY_LENGTH + " символов");
        }

        String index = requiredText(request, "index");
        if (!"s1".equals(index) && !"s2".equals(index)) {
            throw invalid("index должен быть 's1' или 's2'");
        }
        IndexRetriever retriever = requireIndex(index);

        String variantId = requiredText(request, "variant");
        Variant variant = switch (variantId) {
            case "vector" -> Variant.VECTOR;
            case "vector-filter-rerank" -> Variant.VECTOR_FILTER_RERANK;
            case "hybrid-bm25" -> Variant.HYBRID_BM25;
            case "vector-rewrite" -> Variant.VECTOR_REWRITE;
            default -> throw invalid("неизвестный variant '" + variantId + "'");
        };

        int candidatePool = requiredInt(request, "candidatePool");
        int preTopK = requiredInt(request, "preTopK");
        int postTopK = requiredInt(request, "postTopK");
        Double threshold = requiredThreshold(request, "similarityThreshold");
        RetrievalParams params;
        try {
            params = new RetrievalParams(candidatePool, preTopK, postTopK,
                    threshold, RetrievalParams.RRF_K);
        } catch (IllegalArgumentException e) {
            throw invalid(e.getMessage());
        }

        JsonNode includeText = request.get("include_text");
        if (includeText == null || !includeText.isBoolean() || !includeText.booleanValue()) {
            throw invalid("include_text обязателен и должен быть true");
        }

        boolean rewritten = variant.needsRewrittenQuery();
        String effectiveQuery = query;
        if (rewritten) {
            JsonNode rewrite = request.get("rewritten_query");
            if (rewrite == null || rewrite.isNull()
                    || (rewrite.isTextual() && rewrite.asText().isBlank())) {
                throw new RequestException(400, "rewrite_missing",
                        "vector-rewrite требует непустой rewritten_query");
            }
            if (!rewrite.isTextual()) {
                throw invalid("rewritten_query должен быть непустой строкой");
            }
            effectiveQuery = rewrite.asText();
            if (effectiveQuery.length() > MAX_QUERY_LENGTH) {
                throw invalid("rewritten_query длиннее " + MAX_QUERY_LENGTH + " символов");
            }
        }

        VariantEngine engine = new VariantEngine(retriever, params);
        long started = System.nanoTime();
        try {
            VariantRun run = engine.run(variant, effectiveQuery);
            return new ContextResult(Instant.now(), IndexInfo.of(retriever), variant, rewritten,
                    params, run.hits(), elapsedMs(started));
        } catch (RetrievalException e) {
            if (e.kind() == RetrievalException.Kind.SIMILARITY) {
                throw new RequestException(409, "unsupported_index_similarity", e.getMessage());
            }
            if (e.kind() == RetrievalException.Kind.QUERY) {
                throw new RequestException(400, "query_invalid", e.getMessage());
            }
            throw new RequestException(500, "retrieval_error", e.getMessage());
        }
    }

    private IndexRetriever requireIndex(String index) throws RequestException {
        IndexRetriever retriever = byId.get(index);
        if (retriever == null) {
            throw new RequestException(400, "index_unknown",
                    "индекс '" + index + "' не открыт (доступны: " + byId.keySet() + ")");
        }
        return retriever;
    }

    private static String requiredText(JsonNode object, String field) throws RequestException {
        JsonNode value = object.get(field);
        if (value == null || !value.isTextual() || value.asText().isBlank()) {
            throw invalid(field + " должен быть непустой строкой");
        }
        return value.asText();
    }

    private static int requiredInt(JsonNode object, String field) throws RequestException {
        JsonNode value = object.get(field);
        if (value == null || !value.isIntegralNumber() || !value.canConvertToInt()) {
            throw invalid(field + " должен быть целым числом");
        }
        return value.asInt();
    }

    private static Double requiredThreshold(JsonNode object, String field) throws RequestException {
        JsonNode value = object.get(field);
        if (value == null) {
            throw invalid(field + " обязателен и должен быть числом или null");
        }
        if (value.isNull()) {
            return null;
        }
        if (!value.isNumber()) {
            throw invalid(field + " должен быть числом или null");
        }
        return value.asDouble();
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

    private static long elapsedMs(long startedNanos) {
        return (System.nanoTime() - startedNanos) / 1_000_000L;
    }

    private static RequestException invalid(String message) {
        return new RequestException(400, "invalid_request", message);
    }

    /** Список открытых индексов в порядке CLI (диагностика/логи). */
    public List<IndexRetriever> retrievers() {
        return retrievers;
    }

    /** Проверка, что сервис держит ровно этот набор индексов. */
    public boolean hasIndex(String index) {
        return byId.containsKey(Objects.requireNonNull(index, "index"));
    }
}
