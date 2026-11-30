package com.ilyalivingstone.aiadvent.day21.io;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;

/**
 * Чтение JSONL-файлов в Jackson-узлы. Общий API для последующих шагов
 * (metadata, validation, index), чтобы каждый компонент не писал свой парсер.
 */
public final class JsonlReader {

    private static final ObjectMapper MAPPER = new ObjectMapper();

    private JsonlReader() {
    }

    public static List<JsonNode> readObjects(Path path) throws IOException {
        List<JsonNode> records = new ArrayList<>();
        List<String> lines = Files.readAllLines(path, StandardCharsets.UTF_8);
        for (int i = 0; i < lines.size(); i++) {
            String line = lines.get(i);
            if (line.isBlank()) {
                throw new IOException("line " + (i + 1) + ": empty JSONL line");
            }
            try {
                JsonNode node = MAPPER.readTree(line);
                if (!node.isObject()) {
                    throw new IOException("line " + (i + 1) + ": JSONL record must be an object");
                }
                records.add(node);
            } catch (IOException e) {
                throw new IOException("line " + (i + 1) + ": invalid JSON: " + e.getMessage(), e);
            }
        }
        return records;
    }
}
