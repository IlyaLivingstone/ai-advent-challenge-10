package com.ilyalivingstone.aiadvent.day22.cli;

import com.ilyalivingstone.aiadvent.day22.retrieval.HybridRetriever;

import java.nio.file.InvalidPathException;
import java.nio.file.Path;

/**
 * Разрешение опции {@code --index}.
 *
 * <p>Порядок: явное значение ({@code s1}/{@code s2}/{@code PATH}) важнее
 * {@code RAG_INDEX_DIR}, а если не задано ничего — {@code data/index-s1}.
 * Алиасы указывают на локальную копию индекса Day 21 в git-ignored
 * {@code data/}.</p>
 */
public final class IndexPaths {

    public static final String ENV_INDEX_DIR = "RAG_INDEX_DIR";
    public static final String DEFAULT_INDEX_DIR = "data/index-s1";

    private IndexPaths() {
    }

    /** @param raw значение {@code --index} или {@code null} */
    public static Path resolve(String raw) {
        String value = raw;
        if (value == null || value.isBlank()) {
            value = System.getenv(ENV_INDEX_DIR);
        }
        if (value == null || value.isBlank()) {
            value = DEFAULT_INDEX_DIR;
        }
        try {
            if ("s1".equals(value)) {
                return Path.of("data", "index-s1");
            }
            if ("s2".equals(value)) {
                return Path.of("data", "index-s2");
            }
            return Path.of(value);
        } catch (InvalidPathException e) {
            throw new CliException(ExitCodes.ARGUMENTS,
                    "некорректный путь индекса: " + value + " (" + e.getMessage() + ")");
        }
    }

    /** Идентификатор индекса для evidence: {@code s1}/{@code s2} или basename. */
    public static String id(Path indexDir) {
        return HybridRetriever.indexIdOf(indexDir);
    }
}
