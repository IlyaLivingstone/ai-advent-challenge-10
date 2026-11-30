package com.ilyalivingstone.aiadvent.day21.index;

import com.ilyalivingstone.aiadvent.day21.model.Chunk;

/**
 * Версионированный контекст эмбеддинга и ключ кэша.
 *
 * <p>В donor-проекте текст вектора был
 * {@code repo+path+symbol+fqn+title+text}. В generic-модели дня 21 нет
 * {@code repo}, зато есть {@code section}, поэтому контекст сменён на
 * {@code path+symbol+fqn+title+section+text}. Новая версия контекста означает
 * новый префикс ключа кэша: старые векторы не будут молча переиспользованы.</p>
 */
public final class EmbeddingContext {

    /** Человекочитаемая версия схемы — попадает в {@code index-meta.json}. */
    public static final String VERSION = "path+symbol+fqn+title+section-v1";

    /** Префикс ключа кэша; отличается от donor {@code context-v1:}. */
    public static final String CACHE_KEY_PREFIX = "d21-context-v1:";

    private EmbeddingContext() {
    }

    /** Текст, который уходит в эмбеддер: контекст чанка, затем его текст. */
    public static String text(Chunk chunk) {
        StringBuilder text = new StringBuilder(chunk.text().length() + 128);
        appendContext(text, chunk.path());
        appendContext(text, chunk.symbol());
        appendContext(text, chunk.fqn());
        appendContext(text, chunk.title());
        appendContext(text, chunk.section());
        text.append(chunk.text());
        return text.toString();
    }

    /** Ключ кэша для чанка. */
    public static String cacheKey(String chunkId) {
        return CACHE_KEY_PREFIX + chunkId;
    }

    /** Prefix → chunk id; {@code null}, если ключ не принадлежит этой схеме. */
    public static String chunkIdFromCacheKey(String key) {
        return key != null && key.startsWith(CACHE_KEY_PREFIX)
                ? key.substring(CACHE_KEY_PREFIX.length())
                : null;
    }

    private static void appendContext(StringBuilder target, String value) {
        if (value != null && !value.isBlank()) {
            target.append(value).append('\n');
        }
    }
}
