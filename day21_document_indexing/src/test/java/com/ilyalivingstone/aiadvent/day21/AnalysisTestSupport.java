package com.ilyalivingstone.aiadvent.day21;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.ilyalivingstone.aiadvent.day21.analysis.CodePoints;
import com.ilyalivingstone.aiadvent.day21.analysis.CompareCommand;
import com.ilyalivingstone.aiadvent.day21.analysis.CorpusModel;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/** Синтетические фикстуры для JUnit-тестов analysis-слоя (без приватного корпуса). */
final class AnalysisTestSupport {

    static final ObjectMapper MAPPER = new ObjectMapper();
    static final String UNIT = "rc-robot/course-corpus";

    private AnalysisTestSupport() {
    }

    record CompareRun(int code, JsonNode report, Path out, String stdout, String stderr) {
    }

    /** Пишет синтетический корпус и manifest.json; возвращает путь manifest. */
    static Path writeCorpus(Path root, Map<String, String> files) throws IOException {
        return writeCorpus(root, files, null);
    }

    static Path writeCorpus(Path root, Map<String, String> files,
                            java.util.function.Consumer<ObjectNode> manifestCustomizer) throws IOException {
        Path corpus = root.resolve("corpus");
        Path unitRoot = corpus.resolve(UNIT);
        ObjectNode manifest = MAPPER.createObjectNode();
        manifest.put("schema_version", 1);
        manifest.put("generator", "tests");
        ObjectNode corpusNode = manifest.putObject("corpus");
        corpusNode.put("unit", UNIT);
        corpusNode.put("raw", "raw");
        corpusNode.put("git_marker", "disabled");
        var documents = manifest.putArray("documents");
        List<String> sorted = new ArrayList<>(files.keySet());
        sorted.sort(Comparator.naturalOrder());
        for (String rel : sorted) {
            String text = files.get(rel);
            Path actual = unitRoot.resolve(rel);
            Files.createDirectories(actual.getParent());
            Files.writeString(actual, text);
            ObjectNode entry = documents.addObject();
            entry.put("path", UNIT + "/" + rel);
            entry.put("source_type", CorpusModel.inferSourceType(rel));
            entry.put("format", CorpusModel.inferFormat(rel));
            entry.put("title", CorpusModel.titleFromPath(rel));
            entry.put("chars", CodePoints.length(text));
            entry.put("lines", (int) text.chars().filter(ch -> ch == '\n').count());
        }
        if (manifestCustomizer != null) {
            manifestCustomizer.accept(manifest);
        }
        Path manifestPath = corpus.resolve("manifest.json");
        Files.writeString(manifestPath, MAPPER.writerWithDefaultPrettyPrinter().writeValueAsString(manifest));
        return manifestPath;
    }

    static void writeJsonl(Path path, List<ObjectNode> rows) throws IOException {
        Files.createDirectories(path.toAbsolutePath().getParent());
        StringBuilder content = new StringBuilder();
        for (ObjectNode row : rows) {
            content.append(MAPPER.writeValueAsString(row)).append('\n');
        }
        Files.writeString(path, content.toString());
    }

    static List<JsonNode> readJsonl(Path path) throws IOException {
        List<JsonNode> rows = new ArrayList<>();
        for (String line : Files.readAllLines(path)) {
            if (!line.isBlank()) {
                rows.add(MAPPER.readTree(line));
            }
        }
        return rows;
    }

    static ObjectNode makeChunk(String rel, String source, String id,
                                Integer start, Integer end, String text,
                                boolean synthetic, Map<String, Object> metadata) {
        if (text == null) {
            text = CodePoints.substring(source, start, end);
        }
        ObjectNode row = MAPPER.createObjectNode();
        row.put("chunk_id", id);
        row.put("id", id);
        row.put("path", rel);
        row.put("file", rel);
        row.put("text", text);
        row.put("chars", text.length());
        row.put("synthetic", synthetic);
        if (start != null && end != null) {
            row.put("startChar", start);
            row.put("endChar", end);
            row.put("startLine", lineNumber(source, start));
            row.put("endLine", lineNumber(source, end - 1));
        }
        if (metadata != null) {
            for (Map.Entry<String, Object> entry : metadata.entrySet()) {
                put(row, entry.getKey(), entry.getValue());
            }
        }
        return row;
    }

    static void put(ObjectNode row, String key, Object value) {
        if (value == null) {
            row.putNull(key);
        } else if (value instanceof String string) {
            row.put(key, string);
        } else if (value instanceof Integer integer) {
            row.put(key, integer);
        } else if (value instanceof Long longValue) {
            row.put(key, longValue);
        } else if (value instanceof Boolean bool) {
            row.put(key, bool);
        } else {
            row.set(key, MAPPER.valueToTree(value));
        }
    }

    static int lineNumber(String text, int codePointOffset) {
        return CodePoints.lineNumber(text, codePointOffset);
    }

    static CompareRun runCompare(Path tmp, Path corpus, List<ObjectNode> s1,
                                 List<ObjectNode> s2, Path indexS1, Path indexS2,
                                 boolean strict, boolean noExamples, String... extra)
            throws IOException {
        Path s1Path = tmp.resolve("s1.jsonl");
        Path s2Path = tmp.resolve("s2.jsonl");
        writeJsonl(s1Path, s1);
        writeJsonl(s2Path, s2);
        Path out = tmp.resolve("out");
        List<String> args = new ArrayList<>();
        args.add("--s1");
        args.add(s1Path.toString());
        args.add("--s2");
        args.add(s2Path.toString());
        args.add("--corpus");
        args.add(corpus.toString());
        args.add("--out");
        args.add(out.toString());
        if (indexS1 != null) {
            args.add("--index-s1");
            args.add(indexS1.toString());
        }
        if (indexS2 != null) {
            args.add("--index-s2");
            args.add(indexS2.toString());
        }
        if (strict) {
            args.add("--strict");
        }
        if (noExamples) {
            args.add("--no-examples");
        }
        args.addAll(List.of(extra));
        int code = new CompareCommand().run(args.toArray(String[]::new));
        JsonNode report = Files.isRegularFile(out.resolve("report.json"))
                ? MAPPER.readTree(Files.readString(out.resolve("report.json")))
                : MAPPER.createObjectNode();
        return new CompareRun(code, report, out, "", "");
    }

    static void assertSameBytes(byte[] expected, byte[] actual, String label) {
        if (java.util.Arrays.equals(expected, actual)) {
            return;
        }
        int limit = Math.min(expected.length, actual.length);
        int offset = 0;
        while (offset < limit && expected[offset] == actual[offset]) {
            offset++;
        }
        int start = Math.max(0, offset - 80);
        String left = new String(expected, start, Math.min(200, expected.length - start),
                java.nio.charset.StandardCharsets.UTF_8);
        String right = new String(actual, start, Math.min(200, actual.length - start),
                java.nio.charset.StandardCharsets.UTF_8);
        org.junit.jupiter.api.Assertions.fail(label + " differs at byte " + offset
                + " (expected length " + expected.length + ", actual " + actual.length + ")\n"
                + "expected: " + left + "\nactual:   " + right);
    }

    static Map<String, Object> map(Object... keyValues) {
        Map<String, Object> map = new LinkedHashMap<>();
        for (int index = 0; index + 1 < keyValues.length; index += 2) {
            map.put((String) keyValues[index], keyValues[index + 1]);
        }
        return map;
    }
}
