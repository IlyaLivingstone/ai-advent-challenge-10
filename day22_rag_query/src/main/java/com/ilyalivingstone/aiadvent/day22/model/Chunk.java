package com.ilyalivingstone.aiadvent.day22.model;

import java.util.Objects;
import java.util.Set;
import java.util.regex.Pattern;

/**
 * Финальный чанк корпуса дня 21 в generic-модели без A3Lab repo/VCS-полей.
 *
 * <p>Поля соответствуют контракту JSONL: {@code id}, {@code path}, {@code type},
 * {@code symbolKind}, {@code symbol}, {@code fqn}, {@code title}, {@code note},
 * {@code startLine}/{@code endLine}, {@code text}, плюс метаданные
 * {@code source}, {@code section}, {@code strategy}, {@code synthetic},
 * {@code startChar}/{@code endChar}. Производные {@code lines}, {@code chars},
 * {@code file} и {@code chunk_id} вычисляются методами и пишутся сериализатором.</p>
 *
 * <p>Модель общая для структурированной (S1) и fixed-size (S2) нарезки:
 * у S2 {@code startChar}/{@code endChar} могут указывать на границы внутри
 * строки, у синтетических сводок их нет.</p>
 */
public record Chunk(
        String id,
        String path,
        String type,
        String symbolKind,
        String symbol,
        String fqn,
        String title,
        String note,
        int startLine,
        int endLine,
        String text,
        String source,
        String section,
        String strategy,
        boolean synthetic,
        String syntheticReason,
        Integer startChar,
        Integer endChar) {

    public static final Set<String> TYPES = Set.of("code", "doc");
    public static final Set<String> SOURCE_TYPES = Set.of("readme", "article", "pdf", "code");
    public static final Set<String> STRATEGIES = Set.of("structured", "fixed");

    private static final Pattern HEX_ID = Pattern.compile("^[0-9a-f]{16}$");

    public Chunk {
        Objects.requireNonNull(id, "id");
        if (!HEX_ID.matcher(id).matches()) {
            throw new IllegalArgumentException("id must be 16 lowercase hex characters: " + id);
        }
        Objects.requireNonNull(path, "path");
        if (!isSafeRelativePath(path)) {
            throw new IllegalArgumentException("path must be a relative POSIX path: " + path);
        }
        if (!TYPES.contains(type)) {
            throw new IllegalArgumentException("type must be code|doc, got " + type);
        }
        if (startLine < 1 || endLine < startLine) {
            throw new IllegalArgumentException("bad line range " + startLine + "-" + endLine + " in " + path);
        }
        Objects.requireNonNull(text, "text");
        if (source != null && !SOURCE_TYPES.contains(source)) {
            throw new IllegalArgumentException("source must be one of " + SOURCE_TYPES + ", got " + source);
        }
        if (strategy != null && !STRATEGIES.contains(strategy)) {
            throw new IllegalArgumentException("strategy must be one of " + STRATEGIES + ", got " + strategy);
        }
        if ((startChar == null) != (endChar == null)) {
            throw new IllegalArgumentException("startChar and endChar must be set together");
        }
        if (startChar != null && (startChar < 0 || endChar < startChar)) {
            throw new IllegalArgumentException("bad character range " + startChar + "-" + endChar);
        }
        if (synthetic && startChar != null) {
            throw new IllegalArgumentException("synthetic chunk must not have exact offsets: " + path);
        }
    }

    private static boolean isSafeRelativePath(String path) {
        if (path.isBlank() || path.startsWith("/") || path.contains("\\")
                || path.contains("\n") || path.contains("\r")) {
            return false;
        }
        for (String segment : path.split("/", -1)) {
            if (segment.isEmpty() || segment.equals(".") || segment.equals("..")) {
                return false;
            }
        }
        return true;
    }

    /** Ссылка вида {@code path:start-end}. */
    public String ref() {
        return path + ":" + startLine + "-" + endLine;
    }

    /** Поле JSONL {@code lines}. */
    public String lines() {
        return startLine + "-" + endLine;
    }

    /** Размер текста в UTF-16 code units — контракт проекта для JSONL-поля {@code chars}. */
    public int chars() {
        return text.length();
    }

    /** Поле JSONL {@code file}; совпадает с {@code path}. */
    public String file() {
        return path;
    }

    /** Поле JSONL {@code chunk_id}; совпадает с {@code id}. */
    public String chunkId() {
        return id;
    }

    /** Текст является доказанным точным срезом исходного документа. */
    public boolean exactSlice() {
        return startChar != null;
    }
}
