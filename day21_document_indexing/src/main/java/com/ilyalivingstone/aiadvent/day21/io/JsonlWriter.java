package com.ilyalivingstone.aiadvent.day21.io;

import com.ilyalivingstone.aiadvent.day21.model.Chunk;

import java.io.BufferedWriter;
import java.io.Closeable;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardOpenOption;

/**
 * Запись индекса в JSONL: один чанк — одна строка, UTF-8, без ASCII-эскейпа
 * кириллицы, детерминированный порядок полей.
 *
 * <p>Адаптация {@code ru.a3lab.sufler.indexer.io.JsonlWriter}: A3Lab-поля
 * repo/branch/commit заменены generic-метаданными дня 21; {@code file},
 * {@code chunk_id}, {@code lines} и {@code chars} остаются производными.</p>
 */
public final class JsonlWriter implements Closeable {

    private final BufferedWriter writer;
    private long count;

    public JsonlWriter(Path out) throws IOException {
        Path parent = out.toAbsolutePath().getParent();
        if (parent != null) {
            Files.createDirectories(parent);
        }
        this.writer = Files.newBufferedWriter(out, StandardCharsets.UTF_8,
                StandardOpenOption.CREATE, StandardOpenOption.TRUNCATE_EXISTING, StandardOpenOption.WRITE);
    }

    public void write(Chunk chunk) throws IOException {
        writer.write(toJson(chunk));
        writer.newLine();
        count++;
    }

    public long count() {
        return count;
    }

    @Override
    public void close() throws IOException {
        writer.close();
    }

    public static String toJson(Chunk c) {
        StringBuilder sb = new StringBuilder(256 + c.text().length());
        sb.append('{');
        field(sb, "id", Json.quote(c.id()));
        field(sb, "path", Json.quote(c.path()));
        field(sb, "type", Json.quote(c.type()));
        field(sb, "symbolKind", Json.quote(c.symbolKind()));
        field(sb, "symbol", Json.quote(c.symbol()));
        field(sb, "fqn", Json.quote(c.fqn()));
        field(sb, "title", Json.quote(c.title()));
        field(sb, "lines", Json.quote(c.lines()));
        field(sb, "startLine", Json.number(c.startLine()));
        field(sb, "endLine", Json.number(c.endLine()));
        field(sb, "chars", Json.number(c.chars()));
        field(sb, "note", Json.quote(c.note()));
        field(sb, "source", Json.quote(c.source()));
        field(sb, "file", Json.quote(c.file()));
        field(sb, "section", Json.quote(c.section()));
        field(sb, "chunk_id", Json.quote(c.chunkId()));
        field(sb, "strategy", Json.quote(c.strategy()));
        field(sb, "synthetic", Json.bool(c.synthetic()));
        field(sb, "exact_slice", Json.bool(c.exactSlice()));
        if (c.startChar() != null) {
            field(sb, "startChar", Json.number(c.startChar()));
            field(sb, "endChar", Json.number(c.endChar()));
        }
        if (c.syntheticReason() != null) {
            field(sb, "synthetic_reason", Json.quote(c.syntheticReason()));
        }
        field(sb, "text", Json.quote(c.text()));
        sb.setLength(sb.length() - 1);
        return sb.append('}').toString();
    }

    private static void field(StringBuilder sb, String name, String value) {
        sb.append('"').append(name).append("\":").append(value).append(',');
    }
}
