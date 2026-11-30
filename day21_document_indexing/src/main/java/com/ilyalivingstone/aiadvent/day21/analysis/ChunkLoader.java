package com.ilyalivingstone.aiadvent.day21.analysis;

import com.fasterxml.jackson.databind.JsonNode;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;

/** Чтение chunk JSONL в {@link ChunkRecord} с мягкими алиасами полей. */
public final class ChunkLoader {

    private ChunkLoader() {
    }

    public static List<ChunkRecord> load(Path path, List<String> warnings) {
        if (!Files.isRegularFile(path)) {
            throw AnalysisException.config("chunks file not found: " + path);
        }
        List<AnalysisIo.RawLine> lines;
        try {
            lines = AnalysisIo.readLines(path);
        } catch (IOException e) {
            throw AnalysisException.config(path + ": " + e.getMessage(), e);
        }
        List<ChunkRecord> chunks = new ArrayList<>();
        for (AnalysisIo.RawLine line : lines) {
            if (line.text().isBlank()) {
                continue;
            }
            JsonNode row;
            try {
                row = FixedChunker.MAPPER.readTree(line.text());
            } catch (IOException e) {
                throw AnalysisException.config(path + ":" + line.number()
                        + ": invalid JSON: " + e.getMessage(), e);
            }
            if (row == null || !row.isObject()) {
                throw AnalysisException.config(path + ":" + line.number()
                        + ": chunk record must be a JSON object");
            }
            String chunkId = textOrNull(row.get("chunk_id"));
            String id = textOrNull(row.get("id"));
            if (chunkId != null && !chunkId.isBlank()) {
                if (id != null && !id.isBlank() && !id.equals(chunkId)) {
                    warnings.add(path + ":" + line.number() + ": chunk_id != id; chunk_id used");
                }
            } else if (id != null && !id.isBlank()) {
                chunkId = id;
            } else {
                throw AnalysisException.config(path + ":" + line.number()
                        + ": chunk has neither chunk_id nor id");
            }
            String text = textOrNull(row.get("text"));
            if (text == null) {
                throw AnalysisException.config(path + ":" + line.number()
                        + ": chunk '" + chunkId + "' has no string text");
            }
            Integer startLine = intOrNull(row.get("startLine"));
            Integer endLine = intOrNull(row.get("endLine"));
            String linesValue = textOrNull(row.get("lines"));
            if ((startLine == null || endLine == null) && linesValue != null) {
                java.util.regex.Matcher matcher = java.util.regex.Pattern
                        .compile("\\s*(\\d+)\\s*-\\s*(\\d+)\\s*").matcher(linesValue);
                if (matcher.matches()) {
                    if (startLine == null) {
                        startLine = Integer.parseInt(matcher.group(1));
                    }
                    if (endLine == null) {
                        endLine = Integer.parseInt(matcher.group(2));
                    }
                }
            }
            Integer startChar = firstInt(row, "startChar", "start_char", "startOffset");
            Integer endChar = firstInt(row, "endChar", "end_char", "endOffset");
            chunks.add(new ChunkRecord(
                    chunks.size(),
                    chunkId,
                    textOrNull(row.get("path")),
                    textOrNull(row.get("file")),
                    text,
                    startLine,
                    endLine,
                    startChar,
                    endChar,
                    boolOrFalse(row.get("synthetic")),
                    firstText(row, "source", "source_type"),
                    textOrNull(row.get("title")),
                    textOrNull(row.get("section")),
                    textOrNull(row.get("symbol")),
                    textOrNull(row.get("fqn")),
                    textOrNull(row.get("symbolKind")),
                    textOrNull(row.get("type")),
                    intOrNull(row.get("chars")),
                    row));
        }
        return chunks;
    }

    public static Integer intOrNull(JsonNode value) {
        if (value == null || value.isNull() || value.isBoolean()) {
            return null;
        }
        if (value.isIntegralNumber() && value.canConvertToInt()) {
            return value.asInt();
        }
        if (value.isFloatingPointNumber() && value.asDouble() == Math.rint(value.asDouble())
                && value.asDouble() >= Integer.MIN_VALUE && value.asDouble() <= Integer.MAX_VALUE) {
            return (int) value.asDouble();
        }
        if (value.isTextual() && value.asText().strip().matches("-?\\d+")) {
            try {
                return Integer.parseInt(value.asText().strip());
            } catch (NumberFormatException ignored) {
                return null;
            }
        }
        return null;
    }

    public static String textOrNull(JsonNode value) {
        if (value == null || value.isNull()) {
            return null;
        }
        return value.isTextual() ? value.asText() : value.asText();
    }

    public static boolean boolOrFalse(JsonNode value) {
        if (value == null || value.isNull()) {
            return false;
        }
        if (value.isBoolean()) {
            return value.asBoolean();
        }
        if (value.isTextual()) {
            String text = value.asText().strip().toLowerCase(java.util.Locale.ROOT);
            return text.equals("true") || text.equals("1") || text.equals("yes");
        }
        return false;
    }

    private static Integer firstInt(JsonNode row, String... names) {
        for (String name : names) {
            Integer value = intOrNull(row.get(name));
            if (value != null) {
                return value;
            }
        }
        return null;
    }

    private static String firstText(JsonNode row, String... names) {
        for (String name : names) {
            String value = textOrNull(row.get(name));
            if (value != null && !value.isBlank()) {
                return value;
            }
        }
        return null;
    }
}
