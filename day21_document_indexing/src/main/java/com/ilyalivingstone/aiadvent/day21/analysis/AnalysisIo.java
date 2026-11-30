package com.ilyalivingstone.aiadvent.day21.analysis;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.SerializationFeature;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.JsonNodeFactory;
import com.fasterxml.jackson.databind.node.ObjectNode;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.util.ArrayList;
import java.util.Iterator;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;

/** Детерминированный JSON/JSONL I/O для analysis-слоя. */
public final class AnalysisIo {

    public static final ObjectMapper MAPPER = new ObjectMapper()
            .enable(SerializationFeature.INDENT_OUTPUT);

    private AnalysisIo() {
    }

    /** Строка JSONL с исходным номером (1-based). */
    public record RawLine(int number, String text) {
    }

    /** Строгое чтение JSONL: UTF-8, строки без завершающих LF/CRLF. */
    public static List<RawLine> readLines(Path path) throws IOException {
        String content = CodePoints.readUtf8(path);
        List<RawLine> lines = new ArrayList<>();
        int start = 0;
        int number = 0;
        for (int index = 0; index <= content.length(); index++) {
            if (index == content.length() || content.charAt(index) == '\n') {
                if (index == content.length() && start == content.length()) {
                    break;
                }
                number++;
                String line = content.substring(start, index);
                if (line.endsWith("\r")) {
                    line = line.substring(0, line.length() - 1);
                }
                lines.add(new RawLine(number, line));
                start = index + 1;
            }
        }
        return lines;
    }

    /** Разбирает JSONL в объекты; пустые строки обрабатывает вызывающий. */
    public static List<JsonNode> readObjects(Path path, boolean skipBlank) throws IOException {
        List<JsonNode> records = new ArrayList<>();
        for (RawLine line : readLines(path)) {
            if (line.text().isBlank()) {
                if (skipBlank) {
                    continue;
                }
                throw AnalysisException.data("line " + line.number() + ": empty JSONL line");
            }
            JsonNode node = MAPPER.readTree(line.text());
            if (node == null || !node.isObject()) {
                throw AnalysisException.data("line " + line.number() + ": JSONL record must be an object");
            }
            records.add(node);
        }
        return records;
    }

    public static void writeAtomic(Path path, String content) throws IOException {
        Path parent = path.toAbsolutePath().getParent();
        if (parent != null) {
            Files.createDirectories(parent);
        }
        Path temp = path.resolveSibling(path.getFileName() + ".tmp");
        Files.writeString(temp, content, StandardCharsets.UTF_8);
        Files.move(temp, path, StandardCopyOption.REPLACE_EXISTING);
    }

    public static void writeJsonAtomic(Path path, JsonNode payload) throws IOException {
        writeAtomic(path, MAPPER.writeValueAsString(sortKeys(payload)) + "\n");
    }

    public static String compact(JsonNode payload) {
        try {
            return new ObjectMapper().writeValueAsString(payload);
        } catch (JsonProcessingException e) {
            throw new IllegalStateException("cannot serialize JSON", e);
        }
    }

    /** Рекурсивно сортирует ключи объектов (аналог Python {@code sort_keys=True}). */
    public static JsonNode sortKeys(JsonNode node) {
        if (node == null) {
            return JsonNodeFactory.instance.nullNode();
        }
        if (node.isObject()) {
            Map<String, JsonNode> sorted = new TreeMap<>();
            Iterator<Map.Entry<String, JsonNode>> fields = node.fields();
            while (fields.hasNext()) {
                Map.Entry<String, JsonNode> entry = fields.next();
                sorted.put(entry.getKey(), sortKeys(entry.getValue()));
            }
            ObjectNode result = JsonNodeFactory.instance.objectNode();
            for (Map.Entry<String, JsonNode> entry : sorted.entrySet()) {
                result.set(entry.getKey(), entry.getValue());
            }
            return result;
        }
        if (node.isArray()) {
            ArrayNode result = JsonNodeFactory.instance.arrayNode();
            for (JsonNode item : node) {
                result.add(sortKeys(item));
            }
            return result;
        }
        return node;
    }

    public static String displayPath(Path path) {
        Path absolute = path.toAbsolutePath().normalize();
        Path cwd = Path.of("").toAbsolutePath().normalize();
        if (absolute.startsWith(cwd)) {
            return cwd.relativize(absolute).toString().replace('\\', '/');
        }
        return path.isAbsolute() || absolute.startsWith(cwd.getRoot())
                ? path.getFileName().toString()
                : path.toString().replace('\\', '/');
    }
}
