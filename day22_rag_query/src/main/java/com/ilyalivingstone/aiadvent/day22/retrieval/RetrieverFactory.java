package com.ilyalivingstone.aiadvent.day22.retrieval;

import com.ilyalivingstone.aiadvent.day22.embed.Embedder;
import com.ilyalivingstone.aiadvent.day22.embed.HashingEmbedder;
import com.ilyalivingstone.aiadvent.day22.embed.OnnxBgeM3Embedder;

import java.nio.file.Path;
import java.util.Locale;

/**
 * Единая фабрика retriever'ов для CLI-команд {@code search}/{@code ask}.
 *
 * <p>Команды не создают Lucene-reader и эмбеддеры сами: путь индекса,
 * проверка модели, фикстурный режим и конфигурация гибрида живут здесь,
 * чтобы {@code search} и {@code ask} искали одинаково.</p>
 */
public final class RetrieverFactory {

    /** bge-m3 (боевой режим, нужен EMBEDDING_MODEL_PATH). */
    public static final String BGE_M3 = "bge-m3";
    /** Feature-hashing эмбеддер только для offline-тестов (allowFixtureIndex). */
    public static final String HASH_256 = "hash-256";
    /** BM25 без kNN и без модели. */
    public static final String BM25 = "bm25";

    private static final int HASH_DIM = 256;

    private RetrieverFactory() {
    }

    /** Гибрид с дефолтной конфигурацией, у которой top-k переопределён. */
    public static HybridRetriever open(Path indexDir, String embedderName, Path modelPath,
                                       boolean allowFixtureIndex, int topK) throws RetrievalException {
        return open(indexDir, embedderName, modelPath, allowFixtureIndex,
                RetrievalConfig.defaults().withTopK(topK));
    }

    /**
     * Открывает гибридный retriever.
     *
     * @param indexDir         каталог готового Lucene-индекса
     * @param embedderName     {@link #BGE_M3}, {@link #HASH_256} или {@link #BM25}
     * @param modelPath        путь к bge-m3; {@code null} — взять EMBEDDING_MODEL_PATH
     * @param allowFixtureIndex разрешить hash-* индекс (только offline-тесты)
     * @param config           параметры поиска
     */
    public static HybridRetriever open(Path indexDir, String embedderName, Path modelPath,
                                       boolean allowFixtureIndex, RetrievalConfig config)
            throws RetrievalException {
        String name = normalizeName(embedderName);
        RetrievalConfig effective = config.withAllowFixtureIndex(allowFixtureIndex);
        if (BM25.equals(name)) {
            return bm25Only(indexDir, effective);
        }
        Embedder embedder = embedder(name, modelPath, allowFixtureIndex);
        try {
            return new HybridRetriever(indexDir, embedder, effective);
        } catch (RetrievalException e) {
            // HybridRetriever не стал владельцем эмбеддера: закрываем сами,
            // чтобы ONNX-сессия не утекала при ошибке открытия индекса.
            embedder.close();
            throw e;
        }
    }

    /** BM25-only retriever: не требует модели и векторов в индексе. */
    public static HybridRetriever bm25Only(Path indexDir, RetrievalConfig config) throws RetrievalException {
        return new HybridRetriever(indexDir, null, config.withKnn(false));
    }

    /**
     * Создаёт эмбеддер по имени.
     *
     * @throws RetrievalException kind=MODEL, если bge-m3 не найден/не загрузился;
     *                            kind=CONFIG для неизвестного имени или hash-* без fixture-режима
     */
    public static Embedder embedder(String name, Path modelPath, boolean allowFixtureIndex)
            throws RetrievalException {
        String normalized = normalizeName(name);
        return switch (normalized) {
            case HASH_256 -> {
                if (!allowFixtureIndex) {
                    throw new RetrievalException(RetrievalException.Kind.CONFIG,
                            "эмбеддер " + HASH_256 + " разрешён только для offline-тестов "
                                    + "(--allow-fixture-index); для приёмочного прогона нужен " + BGE_M3);
                }
                yield new HashingEmbedder(HASH_DIM);
            }
            case BGE_M3 -> openBge(modelPath);
            default -> throw new RetrievalException(RetrievalException.Kind.CONFIG,
                    "неизвестный эмбеддер: " + name + " (ожидался " + BGE_M3 + ", "
                            + HASH_256 + " или " + BM25 + ")");
        };
    }

    private static Embedder openBge(Path modelPath) throws RetrievalException {
        Path path = modelPath != null ? modelPath : OnnxBgeM3Embedder.modelPathFromEnv();
        if (path == null) {
            throw new RetrievalException(RetrievalException.Kind.MODEL,
                    "не задан путь к модели bge-m3: export EMBEDDING_MODEL_PATH=<каталог модели> "
                            + "или передайте --model PATH");
        }
        try {
            return OnnxBgeM3Embedder.open(path, OnnxBgeM3Embedder.DEFAULT_MAX_TOKENS,
                    OnnxBgeM3Embedder.DEFAULT_BATCH, 0);
        } catch (RuntimeException | LinkageError e) {
            throw new RetrievalException(RetrievalException.Kind.MODEL,
                    "не удалось загрузить модель bge-m3 из " + path + ": " + e.getMessage(), e);
        }
    }

    private static String normalizeName(String name) {
        if (name == null || name.isBlank()) {
            return BGE_M3;
        }
        return name.trim().toLowerCase(Locale.ROOT);
    }
}
