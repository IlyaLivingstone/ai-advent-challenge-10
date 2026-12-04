package com.ilyalivingstone.aiadvent.day24.embed;

import java.util.ArrayList;
import java.util.List;

/**
 * Источник плотных векторов для чанков.
 *
 * <p>Основная реализация — {@link OnnxBgeM3Embedder} (bge-m3, 1024 измерения,
 * CLS-pooling + L2). {@link HashingEmbedder} — детерминированная заглушка для
 * JUnit и среды без модели; она не семантическая и в метаданных индекса
 * помечается как {@code hash-*}.</p>
 *
 * <p>Перенесено из {@code sufler-rc-robot}
 * ({@code ru.a3lab.sufler.search.embed.Embedder}) в самодостаточный пакет дня 21.</p>
 */
public interface Embedder extends AutoCloseable {

    /** Имя модели — попадает в {@code index-meta.json}. */
    String name();

    /** Размерность вектора. */
    int dim();

    /** Фактический лимит токенов; нужен для версии ключа кэша. */
    default int maxTokens() {
        return 512;
    }

    /** Размер батча инференса (попадает в {@code index-meta.json}). */
    default int batchSize() {
        return 8;
    }

    /** True, если вход длиннее указанного лимита (для выбора версии ключа). */
    default boolean exceedsMaxTokens(String text, int oldMaxTokens) {
        return false;
    }

    /** L2-нормализованный вектор одного текста. */
    float[] embed(String text);

    /** Векторы для пачки текстов; порядок результатов совпадает с порядком входа. */
    default List<float[]> embedAll(List<String> texts) {
        List<float[]> vectors = new ArrayList<>(texts.size());
        for (String text : texts) {
            vectors.add(embed(text));
        }
        return vectors;
    }

    @Override
    default void close() {
    }
}
