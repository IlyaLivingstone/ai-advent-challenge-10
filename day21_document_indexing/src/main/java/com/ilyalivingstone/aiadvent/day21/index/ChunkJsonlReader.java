package com.ilyalivingstone.aiadvent.day21.index;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.ilyalivingstone.aiadvent.day21.model.Chunk;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;

/**
 * Чтение JSONL с чанками дня 21 ({@link Chunk}) для индексатора.
 *
 * <p>Читает ровно те поля, которые пишет {@code io.JsonlWriter}, и проверяет
 * производные поля ({@code file}, {@code chunk_id}, {@code lines}) на
 * согласованность. Номер строки попадает в сообщение об ошибке, чтобы битый
 * JSONL было легко найти.</p>
 */
public final class ChunkJsonlReader {

    private static final ObjectMapper MAPPER = new ObjectMapper();

    private ChunkJsonlReader() {
    }

    /** Строка JSONL и разобранный чанк. */
    public record Entry(int lineNumber, Chunk chunk) {
    }

    /** JSONL не соответствует модели {@link Chunk}. */
    public static final class ChunkFormatException extends Exception {
        private static final long serialVersionUID = 1L;

        public ChunkFormatException(String message) {
            super(message);
        }

        public ChunkFormatException(String message, Throwable cause) {
            super(message, cause);
        }
    }

    public static List<Entry> readAll(Path file) throws IOException, ChunkFormatException {
        if (!Files.isRegularFile(file)) {
            throw new ChunkFormatException("нет файла чанков: " + file);
        }
        List<String> lines = Files.readAllLines(file, StandardCharsets.UTF_8);
        List<Entry> entries = new ArrayList<>(lines.size());
        for (int i = 0; i < lines.size(); i++) {
            String line = lines.get(i);
            if (line.isBlank()) {
                throw new ChunkFormatException("пустая строка " + (i + 1) + " в " + file);
            }
            try {
                JsonNode node = MAPPER.readTree(line);
                if (!node.isObject()) {
                    throw new ChunkFormatException("строка " + (i + 1) + " в " + file + " не JSON-объект");
                }
                Chunk chunk = toChunk(node);
                checkDerived(node, chunk, i + 1, file);
                entries.add(new Entry(i + 1, chunk));
            } catch (ChunkFormatException e) {
                throw e;
            } catch (IOException | RuntimeException e) {
                throw new ChunkFormatException("битая строка " + (i + 1) + " в " + file + ": "
                        + e.getMessage(), e);
            }
        }
        return entries;
    }

    private static Chunk toChunk(JsonNode node) {
        String id = requiredText(node, "id");
        String path = requiredText(node, "path");
        String text = requiredText(node, "text");
        int startLine = requiredInt(node, "startLine");
        int endLine = requiredInt(node, "endLine");
        String type = requiredText(node, "type");
        return new Chunk(
                id,
                path,
                type,
                text(node, "symbolKind"),
                text(node, "symbol"),
                text(node, "fqn"),
                text(node, "title"),
                text(node, "note"),
                startLine,
                endLine,
                text,
                text(node, "source"),
                text(node, "section"),
                text(node, "strategy"),
                node.path("synthetic").asBoolean(false),
                firstText(node, "synthetic_reason", "syntheticReason"),
                integer(node, "startChar"),
                integer(node, "endChar"));
    }

    private static void checkDerived(JsonNode node, Chunk chunk, int lineNumber, Path file)
            throws ChunkFormatException {
        String chunkId = text(node, "chunk_id");
        if (chunkId != null && !chunkId.equals(chunk.id())) {
            throw new ChunkFormatException("строка " + lineNumber + " в " + file
                    + ": chunk_id=" + chunkId + " не совпадает с id=" + chunk.id());
        }
        String fileField = text(node, "file");
        if (fileField != null && !fileField.equals(chunk.path())) {
            throw new ChunkFormatException("строка " + lineNumber + " в " + file
                    + ": file=" + fileField + " не совпадает с path=" + chunk.path());
        }
        String lines = text(node, "lines");
        if (lines != null && !lines.equals(chunk.lines())) {
            throw new ChunkFormatException("строка " + lineNumber + " в " + file
                    + ": lines=" + lines + " не совпадает с " + chunk.lines());
        }
    }

    private static String requiredText(JsonNode node, String field) {
        String value = text(node, field);
        if (value == null || value.isBlank()) {
            throw new IllegalArgumentException("отсутствует обязательное поле " + field);
        }
        return value;
    }

    private static int requiredInt(JsonNode node, String field) {
        JsonNode value = node.get(field);
        if (value == null || value.isNull() || !value.isNumber()) {
            throw new IllegalArgumentException("отсутствует обязательное числовое поле " + field);
        }
        return value.asInt();
    }

    private static String firstText(JsonNode node, String... fields) {
        for (String field : fields) {
            String value = text(node, field);
            if (value != null) {
                return value;
            }
        }
        return null;
    }

    private static String text(JsonNode node, String field) {
        JsonNode value = node.get(field);
        return value == null || value.isNull() ? null : value.asText();
    }

    private static Integer integer(JsonNode node, String field) {
        JsonNode value = node.get(field);
        return value == null || value.isNull() ? null : value.asInt();
    }
}
