package com.ilyalivingstone.aiadvent.day21;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.ilyalivingstone.aiadvent.day21.analysis.AddMetaCommand;
import com.ilyalivingstone.aiadvent.day21.analysis.CodePoints;
import com.ilyalivingstone.aiadvent.day21.analysis.FixedChunkCommand;
import com.ilyalivingstone.aiadvent.day21.cli.CliException;
import com.ilyalivingstone.aiadvent.day21.io.TextLines;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

class AddMetaTest {

    @TempDir
    Path tmp;

    private static final String README = "# Corpus\nline two\nline three\nline four\n";
    private static final String ARTICLE = "# Article\n\nalpha beta gamma\ndelta epsilon\n\n"
            + "## Section\n\nlorem ipsum dolor\nsit amet\n";
    private static final String JAVA = "package demo;\n\n/** Example. */\npublic class Example {\n"
            + "  void run() {\n    call();\n  }\n}\n";
    private static final String BPMN = "<bpmn:process id=\"Flow\">\n"
            + "  <bpmn:startEvent id=\"Start\"/>\n</bpmn:process>\n";

    @Test
    void structuredExactChunksGetOffsetsAndMetadata() throws Exception {
        Path manifest = writeBaseCorpus();
        Path raw = writeRaw(fixtureRecords());
        Path output = tmp.resolve("data").resolve("s1-chunks.jsonl");
        assertEquals(0, run("s1", raw, output, manifest));
        Map<String, JsonNode> records = byId(output);
        Path unitRoot = tmp.resolve("corpus").resolve(AnalysisTestSupport.UNIT);
        for (String id : List.of("1111111111111111", "2222222222222222")) {
            JsonNode record = records.get(id);
            String source = Files.readString(unitRoot.resolve(record.get("path").asText()));
            assertFalse(record.get("synthetic").asBoolean());
            assertTrue(record.get("exact_slice").asBoolean());
            assertEquals(record.get("id").asText(), record.get("chunk_id").asText());
            assertEquals("structured", record.get("strategy").asText());
            assertEquals(record.get("path").asText(), record.get("file").asText());
            assertEquals(record.get("text").asText(), CodePoints.substring(source,
                    record.get("startChar").asInt(), record.get("endChar").asInt()));
            assertEquals(record.get("text").asText().length(), record.get("chars").asInt());
            assertEquals(record.get("title").asText(), record.get("section").asText());
            assertEquals("README.md".equals(record.get("path").asText()) ? "readme" : "article",
                    record.get("source").asText());
        }
        JsonNode method = records.get("3333333333333333");
        assertEquals("code", method.get("source").asText());
        assertEquals("demo.Example#run()", method.get("section").asText());
        assertEquals(CodePoints.length("package demo;\n\n/** Example. */\npublic class Example {\n"),
                method.get("startChar").asInt());
    }

    @Test
    void syntheticSummariesAreMarkedWithoutOffsets() throws Exception {
        Path manifest = writeBaseCorpus();
        Path raw = writeRaw(fixtureRecords());
        Path output = tmp.resolve("data").resolve("s1-chunks.jsonl");
        assertEquals(0, run("s1", raw, output, manifest));
        Map<String, JsonNode> records = byId(output);
        JsonNode classChunk = records.get("4444444444444444");
        JsonNode processChunk = records.get("5555555555555555");
        for (JsonNode record : List.of(classChunk, processChunk)) {
            assertTrue(record.get("synthetic").asBoolean());
            assertFalse(record.get("exact_slice").asBoolean());
            assertFalse(record.has("startChar"));
            assertFalse(record.has("endChar"));
        }
        assertEquals("class-summary", classChunk.get("synthetic_reason").asText());
        assertEquals("process-summary", processChunk.get("synthetic_reason").asText());
        assertEquals("class Example", classChunk.get("title").asText());
        assertEquals("BPMN Flow — этапы", processChunk.get("section").asText());
    }

    @Test
    void originalIndexerFieldsArePreservedAndOutputIsIdempotent() throws Exception {
        Path manifest = writeBaseCorpus();
        Path raw = writeRaw(fixtureRecords());
        Path output = tmp.resolve("data").resolve("s1-chunks.jsonl");
        assertEquals(0, run("s1", raw, output, manifest));
        Map<String, JsonNode> outputById = byId(output);
        for (ObjectNode original : fixtureRecords()) {
            JsonNode enriched = outputById.get(original.get("id").asText());
            for (String field : List.of("id", "path", "lines", "startLine", "endLine", "type",
                    "symbolKind", "symbol", "fqn", "title", "note", "text", "repo", "unit")) {
                if (original.has(field)) {
                    assertEquals(original.get(field).asText(), enriched.get(field).asText(), field);
                }
            }
            assertEquals(original.get("chars").asInt(), enriched.get("chars").asInt());
        }
        Path second = tmp.resolve("data").resolve("s1-second.jsonl");
        assertEquals(0, run("s1", output, second, manifest));
        AnalysisTestSupport.assertSameBytes(Files.readAllBytes(output), Files.readAllBytes(second), "add-meta output");
    }

    @Test
    void duplicateIdsUnknownPathAndTamperingFail() throws Exception {
        Path manifest = writeBaseCorpus();
        List<ObjectNode> records = fixtureRecords();
        records.add(records.get(0).deepCopy());
        Path duplicate = writeRaw(records);
        CliException duplicateError = assertThrows(CliException.class,
                () -> run("s1", duplicate, tmp.resolve("data").resolve("out.jsonl"), manifest));
        assertEquals(4, duplicateError.exitCode());
        assertTrue(duplicateError.getMessage().contains("duplicate chunk id"));

        records = fixtureRecords();
        records.get(0).put("path", "docs/unknown.md");
        Path unknown = writeRaw(records);
        CliException unknownError = assertThrows(CliException.class,
                () -> run("s1", unknown, tmp.resolve("data").resolve("out.jsonl"), manifest));
        assertTrue(unknownError.getMessage().contains("not a document of the corpus manifest"));

        records = fixtureRecords();
        records.get(2).put("text", records.get(2).get("text").asText() + " tampered");
        Path mismatch = writeRaw(records);
        CliException mismatchError = assertThrows(CliException.class,
                () -> run("s1", mismatch, tmp.resolve("data").resolve("out.jsonl"), manifest));
        assertTrue(mismatchError.getMessage().contains("not an exact slice"));

        records = fixtureRecords();
        records.get(0).put("chars", 10_000);
        Path wrongChars = writeRaw(records);
        CliException charsError = assertThrows(CliException.class,
                () -> run("s1", wrongChars, tmp.resolve("data").resolve("out.jsonl"), manifest));
        assertTrue(charsError.getMessage().contains("UTF-16 code units"));

        records = fixtureRecords();
        records.get(0).put("lines", "2-4");
        Path wrongLines = writeRaw(records);
        CliException linesError = assertThrows(CliException.class,
                () -> run("s1", wrongLines, tmp.resolve("data").resolve("out.jsonl"), manifest));
        assertTrue(linesError.getMessage().contains("does not match startLine/endLine"));
    }

    @Test
    void prefixedAndAbsolutePathsAreRejected() throws Exception {
        Path manifest = writeBaseCorpus();
        List<ObjectNode> records = fixtureRecords();
        List<ObjectNode> prefixedRecords = fixtureRecords();
        prefixedRecords.get(0).put("path", AnalysisTestSupport.UNIT + "/README.md");
        CliException prefixed = assertThrows(CliException.class,
                () -> run("s1", writeRaw(prefixedRecords), tmp.resolve("data").resolve("out.jsonl"), manifest));
        assertTrue(prefixed.getMessage().contains("unit-relative"));

        List<ObjectNode> absoluteRecords = fixtureRecords();
        absoluteRecords.get(0).put("path", "/abs/README.md");
        CliException absolute = assertThrows(CliException.class,
                () -> run("s1", writeRaw(absoluteRecords), tmp.resolve("data").resolve("out.jsonl"), manifest));
        assertTrue(absolute.getMessage().contains("relative POSIX path"));
    }

    @Test
    void unicodeOffsetsAreCodePointsAndCharsAreUtf16() throws Exception {
        Map<String, String> files = new LinkedHashMap<>();
        files.put("README.md", README);
        files.put("docs/article.md", ARTICLE);
        files.put("src/main/java/Example.java", JAVA);
        files.put("process/Flow.bpmn", BPMN);
        files.put("docs/unicode.md", "intro 😀 line\n\nsecond line\n");
        Path manifest = AnalysisTestSupport.writeCorpus(tmp, files);
        String source = "intro 😀 line\n\nsecond line\n";
        List<ObjectNode> records = fixtureRecords();
        records.add(indexerRecord("6666666666666666", "docs/unicode.md", 1, 1,
                lineSlice(source, 1, 1), "doc-section", "Unicode", null, "Unicode"));
        records.add(indexerRecord("7777777777777777", "docs/unicode.md", 3, 3,
                lineSlice(source, 3, 3), "doc-section", "Unicode 2", null, "Unicode 2"));
        Path output = tmp.resolve("data").resolve("unicode.jsonl");
        assertEquals(0, run("s1", writeRaw(records), output, manifest));
        Map<String, JsonNode> enriched = byId(output);
        JsonNode withEmoji = enriched.get("6666666666666666");
        assertEquals("intro 😀 line", withEmoji.get("text").asText());
        assertEquals(0, withEmoji.get("startChar").asInt());
        assertEquals(withEmoji.get("text").asText().length(), withEmoji.get("chars").asInt());
        assertEquals(CodePoints.length(withEmoji.get("text").asText()) + 1, withEmoji.get("chars").asInt());
        JsonNode afterEmoji = enriched.get("7777777777777777");
        assertEquals("second line", afterEmoji.get("text").asText());
        assertEquals(14, afterEmoji.get("startChar").asInt());
        assertEquals(afterEmoji.get("text").asText().length(), afterEmoji.get("chars").asInt());
    }

    @Test
    void fixedPassThroughIsIdempotentAndMismatchFails() throws Exception {
        Map<String, String> files = new LinkedHashMap<>();
        files.put("README.md", README);
        files.put("docs/article.md", ARTICLE);
        files.put("src/main/java/Example.java", JAVA);
        Path manifest = AnalysisTestSupport.writeCorpus(tmp, files);
        Path raw = tmp.resolve("data").resolve("s2-raw.jsonl");
        Path config = writeFixedConfig(80, 20, raw);
        assertEquals(0, new FixedChunkCommand().run(new String[]{
                "--config", config.toString(), "--manifest", manifest.toString()}));
        Path output = tmp.resolve("data").resolve("s2-chunks.jsonl");
        assertEquals(0, run("s2", raw, output, manifest));
        List<JsonNode> chunks = AnalysisTestSupport.readJsonl(output);
        assertFalse(chunks.isEmpty());
        assertTrue(chunks.stream().allMatch(chunk -> chunk.get("strategy").asText().equals("fixed")));
        assertTrue(chunks.stream().allMatch(chunk -> !chunk.get("synthetic").asBoolean()));
        assertEquals(chunks.stream().map(chunk -> chunk.get("id").asText()).toList(),
                chunks.stream().map(chunk -> chunk.get("chunk_id").asText()).toList());
        Path second = tmp.resolve("data").resolve("s2-second.jsonl");
        assertEquals(0, run("s2", output, second, manifest));
        AnalysisTestSupport.assertSameBytes(Files.readAllBytes(output), Files.readAllBytes(second), "add-meta output");

        List<JsonNode> tampered = AnalysisTestSupport.readJsonl(raw);
        ObjectNode first = (ObjectNode) tampered.get(0);
        first.put("text", first.get("text").asText() + " tampered");
        Path broken = tmp.resolve("data").resolve("s2-broken.jsonl");
        AnalysisTestSupport.writeJsonl(broken, tampered.stream()
                .map(node -> (ObjectNode) node).toList());
        CliException error = assertThrows(CliException.class,
                () -> run("s2", broken, tmp.resolve("data").resolve("s2-out.jsonl"), manifest));
        assertEquals(4, error.exitCode());
        assertTrue(error.getMessage().contains("no synthetic marker"));
    }

    @Test
    void missingInputAndSameInputOutputAreConfigErrors() throws Exception {
        Path manifest = writeBaseCorpus();
        CliException missing = assertThrows(CliException.class,
                () -> run("s1", tmp.resolve("missing.jsonl"),
                        tmp.resolve("data").resolve("out.jsonl"), manifest));
        assertEquals(2, missing.exitCode());
        assertTrue(missing.getMessage().contains("input JSONL is missing"));

        Path raw = writeRaw(fixtureRecords());
        CliException same = assertThrows(CliException.class,
                () -> run("s1", raw, raw, manifest));
        assertEquals(2, same.exitCode());
        assertTrue(same.getMessage().contains("different files"));
    }

    // ------------------------------------------------------------------

    private Path writeBaseCorpus() throws IOException {
        Map<String, String> files = new LinkedHashMap<>();
        files.put("README.md", README);
        files.put("docs/article.md", ARTICLE);
        files.put("src/main/java/Example.java", JAVA);
        files.put("process/Flow.bpmn", BPMN);
        return AnalysisTestSupport.writeCorpus(tmp, files);
    }

    private int run(String strategy, Path input, Path output, Path manifest) {
        return new AddMetaCommand().run(new String[]{
                "--strategy", strategy,
                "--in", input.toString(),
                "--out", output.toString(),
                "--manifest", manifest.toString()});
    }

    private Path writeRaw(List<ObjectNode> records) throws IOException {
        Path raw = tmp.resolve("data").resolve("raw-" + System.nanoTime() + ".jsonl");
        AnalysisTestSupport.writeJsonl(raw, records);
        return raw;
    }

    private static Map<String, JsonNode> byId(Path path) throws IOException {
        Map<String, JsonNode> records = new LinkedHashMap<>();
        for (JsonNode record : AnalysisTestSupport.readJsonl(path)) {
            records.put(record.get("id").asText(), record);
        }
        return records;
    }

    private static String lineSlice(String text, int startLine, int endLine) {
        return TextLines.sliceByLines(text, startLine, endLine).text();
    }

    private static List<ObjectNode> fixtureRecords() {
        String article = lineSlice(ARTICLE, 8, 9);
        String method = lineSlice(JAVA, 5, 7);
        List<ObjectNode> records = new ArrayList<>();
        records.add(indexerRecord("1111111111111111", "README.md", 1, 4,
                lineSlice(README, 1, 4), "doc-section", "Corpus", null, "Corpus"));
        records.add(indexerRecord("2222222222222222", "docs/article.md", 8, 9,
                article, "doc-section", "Article > Section", null, "Article > Section"));
        records.add(indexerRecord("3333333333333333", "src/main/java/Example.java", 5, 7,
                method, "method", "run", "demo.Example#run()", "method run()"));
        records.add(indexerRecord("4444444444444444", "src/main/java/Example.java", 4, 8,
                "class Example { void run(); }", "class", "Example", "demo.Example",
                "class Example"));
        records.add(indexerRecord("5555555555555555", "process/Flow.bpmn", 1, 3,
                "BPMN process Flow\n- startEvent Start", "process", "Flow", null,
                "BPMN Flow — этапы", "process-summary", "doc"));
        return records;
    }

    private static ObjectNode indexerRecord(String id, String path, int start, int end,
                                             String text, String symbolKind, String symbol,
                                             String fqn, String title) {
        return indexerRecord(id, path, start, end, text, symbolKind, symbol, fqn, title,
                null, null);
    }

    private static ObjectNode indexerRecord(String id, String path, int start, int end,
                                             String text, String symbolKind, String symbol,
                                             String fqn, String title, String note,
                                             String type) {
        ObjectNode record = AnalysisTestSupport.MAPPER.createObjectNode();
        record.put("id", id);
        record.put("repo", "course-corpus");
        record.put("unit", "course-corpus");
        record.put("branch", "master");
        record.putNull("commitSha");
        record.put("path", path);
        record.put("lines", start + "-" + end);
        record.put("startLine", start);
        record.put("endLine", end);
        record.put("type", type != null ? type
                : path.endsWith(".java") || path.endsWith(".bpmn") ? "code" : "doc");
        record.put("symbolKind", symbolKind);
        if (symbol != null) {
            record.put("symbol", symbol);
        } else {
            record.putNull("symbol");
        }
        if (fqn != null) {
            record.put("fqn", fqn);
        } else {
            record.putNull("fqn");
        }
        record.put("title", title);
        record.put("chars", text.length());
        record.putNull("lastCommit");
        record.putNull("lastCommitDate");
        if (note != null) {
            record.put("note", note);
        } else {
            record.putNull("note");
        }
        record.put("text", text);
        return record;
    }

    private Path writeFixedConfig(int window, int overlap, Path output) throws IOException {
        ObjectNode config = AnalysisTestSupport.MAPPER.createObjectNode();
        config.put("schema_version", 1);
        config.put("strategy", "fixed");
        config.put("window_chars", window);
        config.put("overlap_chars", overlap);
        config.put("chars_unit", "unicode-code-points");
        config.put("newline_alignment", true);
        config.put("newline_alignment_fraction", 0.5);
        config.putObject("corpus").put("manifest", "corpus/manifest.json");
        config.put("output", output.toString());
        config.put("require_exact_slice", true);
        config.put("forbid_synthetic", true);
        Path path = tmp.resolve("fixed.json");
        Files.writeString(path, AnalysisTestSupport.MAPPER.writerWithDefaultPrettyPrinter()
                .writeValueAsString(config));
        return path;
    }
}
