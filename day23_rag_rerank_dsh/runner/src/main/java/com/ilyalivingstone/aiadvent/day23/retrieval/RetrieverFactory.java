package com.ilyalivingstone.aiadvent.day23.retrieval;

import com.ilyalivingstone.aiadvent.day23.embed.Embedder;
import com.ilyalivingstone.aiadvent.day23.embed.HashingEmbedder;
import com.ilyalivingstone.aiadvent.day23.embed.OnnxBgeM3Embedder;

import java.nio.file.Path;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;

/**
 * Единая фабрика эмбеддера и набора открытых индексов Day 23.
 *
 * <p>Все индексы процесса используют один эмбеддер (одна ONNX-сессия), чтобы
 * не грузить bge-m3 дважды для S1/S2. Владелец эмбеддера —
 * {@link OpenedIndexes}: он закрывает и Lucene, и модель.</p>
 */
public final class RetrieverFactory {

    /** bge-m3 (боевой режим, нужен EMBEDDING_MODEL_PATH). */
    public static final String BGE_M3 = "bge-m3";
    /** Feature-hashing эмбеддер только для offline-тестов (allowFixtureIndex). */
    public static final String HASH_256 = "hash-256";

    private static final int HASH_DIM = 256;

    private RetrieverFactory() {
    }

    /**
     * Открывает несколько индексов с общим эмбеддером.
     *
     * @param indexDirs        каталоги индексов в порядке CLI; id вычисляется по basename
     * @param embedderName     {@link #BGE_M3} или {@link #HASH_256}
     * @param modelPath        путь к bge-m3; {@code null} — EMBEDDING_MODEL_PATH
     * @param allowFixtureIndex разрешить hash-* индексы (только offline-тесты)
     * @param verifyIntegrity  проверять index-meta/chunks.jsonl/Lucene
     */
    public static OpenedIndexes openAll(List<Path> indexDirs, String embedderName, Path modelPath,
                                        boolean allowFixtureIndex, boolean verifyIntegrity)
            throws RetrievalException {
        if (indexDirs == null || indexDirs.isEmpty()) {
            throw new RetrievalException(RetrievalException.Kind.CONFIG,
                    "не задан ни один --index: нужен s1, s2 или путь к индексу Day 21");
        }
        Embedder embedder = embedder(embedderName, modelPath, allowFixtureIndex);
        List<IndexRetriever> opened = new ArrayList<>(indexDirs.size());
        Map<String, IndexRetriever> byId = new LinkedHashMap<>();
        try {
            for (Path dir : indexDirs) {
                String id = IndexRetriever.indexIdOf(dir);
                if (byId.containsKey(id)) {
                    throw new RetrievalException(RetrievalException.Kind.CONFIG,
                            "индекс '" + id + "' указан дважды (--index " + dir + ")");
                }
                IndexRetriever retriever = new IndexRetriever(dir, id, embedder,
                        RetrievalParams.RRF_K, verifyIntegrity, allowFixtureIndex);
                opened.add(retriever);
                byId.put(id, retriever);
            }
            return new OpenedIndexes(opened, embedder);
        } catch (RetrievalException | RuntimeException e) {
            for (IndexRetriever retriever : opened) {
                retriever.close();
            }
            embedder.close();
            throw e;
        }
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
                    "неизвестный эмбеддер: " + name + " (ожидался " + BGE_M3 + " или "
                            + HASH_256 + ")");
        };
    }

    private static Embedder openBge(Path modelPath) throws RetrievalException {
        Path path = modelPath != null ? modelPath : OnnxBgeM3Embedder.modelPathFromEnv();
        if (path == null) {
            throw new RetrievalException(RetrievalException.Kind.MODEL,
                    "не задан путь к модели bge-m3: export EMBEDDING_MODEL_PATH=<каталог модели> "
                            + "или передайте --embedding-model PATH");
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

    /** Открытые индексы + общий эмбеддер; закрываются вместе. */
    public static final class OpenedIndexes implements AutoCloseable {

        private final List<IndexRetriever> retrievers;
        private final Embedder embedder;

        private OpenedIndexes(List<IndexRetriever> retrievers, Embedder embedder) {
            this.retrievers = List.copyOf(retrievers);
            this.embedder = embedder;
        }

        public List<IndexRetriever> retrievers() {
            return retrievers;
        }

        public Embedder embedder() {
            return embedder;
        }

        @Override
        public void close() {
            for (IndexRetriever retriever : retrievers) {
                retriever.close();
            }
            embedder.close();
        }
    }
}
