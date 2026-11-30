package com.ilyalivingstone.aiadvent.day21.io;

import java.nio.file.Path;
import java.util.HashSet;
import java.util.Set;

/**
 * Проверки относительных POSIX-путей и безопасного разрешения внутри корня.
 * Общий помощник для ingest, scanner и последующих шагов.
 */
public final class PathSafety {

    private PathSafety() {
    }

    /**
     * Проверяет, что значение — относительный POSIX-путь без {@code .}/{@code ..},
     * пустых сегментов, обратных слэшей и переводов строк.
     */
    public static String requireRelativePosix(String value, String label) {
        if (value == null || value.isBlank()) {
            throw new IllegalArgumentException(label + ": path must be a non-empty string");
        }
        if (value.startsWith("/") || value.contains("\\")) {
            throw new IllegalArgumentException(label + ": path must be relative POSIX without backslashes: " + value);
        }
        if (!value.equals(value.strip())) {
            throw new IllegalArgumentException(label + ": path must not have surrounding spaces: " + value);
        }
        if (value.indexOf('\n') >= 0 || value.indexOf('\r') >= 0) {
            throw new IllegalArgumentException(label + ": path must not contain line breaks: " + value);
        }
        for (String segment : value.split("/", -1)) {
            if (segment.isEmpty() || segment.equals(".") || segment.equals("..")) {
                throw new IllegalArgumentException(
                        label + ": path must not contain empty, '.' or '..' segments: " + value);
            }
        }
        return value;
    }

    /** Разрешает относительный путь внутри {@code root} и проверяет, что результат не вышел за корень. */
    public static Path resolveInside(Path root, String relative, String label) {
        requireRelativePosix(relative, label);
        Path normalizedRoot = root.toAbsolutePath().normalize();
        Path resolved = normalizedRoot.resolve(relative).normalize();
        if (!resolved.startsWith(normalizedRoot) || resolved.equals(normalizedRoot)) {
            throw new IllegalArgumentException(label + ": path escapes the root: " + relative);
        }
        return resolved;
    }

    /** {@code path} находится строго внутри {@code parent} (не равен ему). */
    public static boolean isStrictlyInside(Path path, Path parent) {
        Path normalizedPath = path.toAbsolutePath().normalize();
        Path normalizedParent = parent.toAbsolutePath().normalize();
        return normalizedPath.startsWith(normalizedParent) && !normalizedPath.equals(normalizedParent);
    }

    /** Уникальные сегменты пути без пустых значений. */
    public static Set<String> segments(String relative) {
        Set<String> result = new HashSet<>();
        for (String segment : relative.split("/")) {
            if (!segment.isEmpty()) {
                result.add(segment);
            }
        }
        return result;
    }
}
