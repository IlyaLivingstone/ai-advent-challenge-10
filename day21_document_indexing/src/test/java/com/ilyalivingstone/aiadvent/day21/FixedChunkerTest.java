package com.ilyalivingstone.aiadvent.day21;

import com.fasterxml.jackson.databind.JsonNode;
import com.ilyalivingstone.aiadvent.day21.analysis.AnalysisException;
import com.ilyalivingstone.aiadvent.day21.analysis.CodePoints;
import com.ilyalivingstone.aiadvent.day21.analysis.FixedChunkCommand;
import com.ilyalivingstone.aiadvent.day21.analysis.FixedChunker;
import com.ilyalivingstone.aiadvent.day21.analysis.Metrics;
import com.ilyalivingstone.aiadvent.day21.cli.CliException;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeSet;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

class FixedChunkerTest {

    @TempDir
    Path tmp;

    @Test
    void overlapIsExactAndHardLimitIsNeverExceeded() {
        List<FixedChunker.Span> spans = FixedChunker.chunkSpans(
                "a".repeat(2500), 1000, 200, false, 0.5);
        assertEquals(List.of(0, 800, 1600), spans.stream().map(FixedChunker.Span::start).toList());
        assertEquals(List.of(1000, 1000, 900), spans.stream().map(FixedChunker.Span::length).toList());
        for (int index = 0; index + 1 < spans.size(); index++) {
            assertEquals(200, spans.get(index).end() - spans.get(index + 1).start());
        }
        List<FixedChunker.Span> longParagraph = FixedChunker.chunkSpans("z".repeat(4500), 1000, 200, true, 0.5);
        assertTrue(longParagraph.stream().allMatch(span -> span.length() <= 1000));
        assertEquals(0, longParagraph.get(0).start());
        assertEquals(4500, longParagraph.get(longParagraph.size() - 1).end());
    }

    @Test
    void newlineAlignmentUsesRightHalfOnly() {
        String aligned = ("L".repeat(90) + "\n").repeat(20);
        List<FixedChunker.Span> spans = FixedChunker.chunkSpans(aligned, 1000, 200, true, 0.5);
        assertEquals(0, spans.get(0).start());
        assertEquals(909, spans.get(0).end());
        assertEquals('\n', aligned.charAt(909));
        assertEquals(709, spans.get(1).start());

        String leftHalf = "short\n" + "x".repeat(2000);
        List<FixedChunker.Span> leftSpans = FixedChunker.chunkSpans(leftHalf, 1000, 200, true, 0.5);
        assertEquals(0, leftSpans.get(0).start());
        assertEquals(1000, leftSpans.get(0).end());
        assertTrue(leftSpans.stream().allMatch(span -> span.length() <= 1000));
    }

    @Test
    void shortDocumentAndTrailingNewlineAreHandled() {
        String text = "only line\n";
        assertEquals(List.of(new FixedChunker.Span(0, 9)),
                FixedChunker.chunkSpans(text, 1000, 200, true, 0.5));
        List<FixedChunker.Span> spans = FixedChunker.chunkSpans("a".repeat(100) + "\n", 10, 2, true, 0.5);
        assertEquals(100, spans.get(spans.size() - 1).end());
        for (FixedChunker.Span span : spans) {
            assertFalse(CodePoints.substring("a".repeat(100) + "\n", span.start(), span.end()).isEmpty());
        }
    }

    @Test
    void unicodeIsCountedInCodePointsAndCharsInUtf16() {
        String text = "😀".repeat(300) + "\n";
        List<FixedChunker.Span> spans = FixedChunker.chunkSpans(text, 50, 10, false, 0.5);
        assertEquals(List.of(50, 50, 50, 50, 50, 50, 50, 20),
                spans.stream().map(FixedChunker.Span::length).toList());
        for (FixedChunker.Span span : spans) {
            String chunk = CodePoints.substring(text, span.start(), span.end());
            assertEquals(span.length(), CodePoints.length(chunk));
            assertEquals(2 * CodePoints.length(chunk), chunk.length());
            assertFalse(CodePoints.hasLoneSurrogate(chunk));
        }
        String cyrillic = ("Привет, мир! ".repeat(40)).strip() + "\n";
        for (FixedChunker.Span span : FixedChunker.chunkSpans(cyrillic, 100, 20, false, 0.5)) {
            String chunk = CodePoints.substring(cyrillic, span.start(), span.end());
            assertEquals(CodePoints.length(chunk), chunk.length());
        }
    }

    @Test
    void loneSurrogateIsRejected() {
        assertThrows(AnalysisException.class,
                () -> CodePoints.validateSourceText("bad \ud83d surrogate", "bad.md"));
        assertThrows(AnalysisException.class,
                () -> CodePoints.validateSourceText("line\r\nnext", "bad.md"));
    }

    @Test
    void chunkIdIsDeterministicAndSensitive() {
        String first = FixedChunker.chunkId("docs/a.md", 10, 22, "hello window");
        assertEquals(first, FixedChunker.chunkId("docs/a.md", 10, 22, "hello window"));
        assertNotEquals(first, FixedChunker.chunkId("docs/a.md", 11, 22, "hello window"));
        assertNotEquals(first, FixedChunker.chunkId("docs/b.md", 10, 22, "hello window"));
        assertNotEquals(first, FixedChunker.chunkId("docs/a.md", 10, 22, "other window"));
        assertEquals(16, first.length());
        assertTrue(first.matches("^[0-9a-f]{16}$"));
    }

    @Test
    void configValidationRejectsBadWindows() {
        assertThrows(AnalysisException.class, () -> new FixedChunker.Config(0, 0, true, 0.5));
        assertThrows(AnalysisException.class, () -> new FixedChunker.Config(100, 100, true, 0.5));
        assertThrows(AnalysisException.class, () -> new FixedChunker.Config(100, -1, true, 0.5));
        assertThrows(AnalysisException.class, () -> new FixedChunker.Config(100, 10, true, 1.5));
        assertNotNull(FixedChunker.Config.defaults());
    }

    @Test
    void endToEndCommandWritesExactSlicesWithMetadata() throws Exception {
        String article = "# Demo article\n\n"
                + "| row 01 | value 01 |\n".repeat(29)
                + "\n"
                + "- list item 01 with a little text\n".repeat(29)
                + "\nA long tail paragraph " + "y".repeat(260) + "\n";
        Map<String, String> files = new LinkedHashMap<>();
        files.put("README.md", "# Corpus\n\nIntro paragraph for the fixed chunker.\n");
        files.put("docs/article.md", article);
        files.put("src/main/java/Example.java",
                "class Example {\n  void run() {\n    call();\n  }\n}\n");
        Path manifest = AnalysisTestSupport.writeCorpus(tmp, files);
        Path config = writeConfig(120, 30, true, tmp.resolve("data").resolve("s2-raw.jsonl"));
        Path output = tmp.resolve("data").resolve("s2-raw.jsonl");

        int code = new FixedChunkCommand().run(new String[]{
                "--config", config.toString(), "--manifest", manifest.toString()});
        assertEquals(0, code);
        List<JsonNode> chunks = AnalysisTestSupport.readJsonl(output);
        assertTrue(chunks.size() > 5);
        assertEquals(Set.of("README.md", "docs/article.md", "src/main/java/Example.java"),
                new TreeSet<>(chunks.stream().map(node -> node.get("path").asText()).toList()));
        Path unitRoot = tmp.resolve("corpus").resolve(AnalysisTestSupport.UNIT);
        for (JsonNode chunk : chunks) {
            String source = Files.readString(unitRoot.resolve(chunk.get("path").asText()));
            assertEquals("fixed", chunk.get("strategy").asText());
            assertFalse(chunk.get("synthetic").asBoolean());
            assertTrue(chunk.get("exact_slice").asBoolean());
            assertEquals(chunk.get("id").asText(), chunk.get("chunk_id").asText());
            assertEquals(chunk.get("path").asText(), chunk.get("file").asText());
            assertEquals(chunk.get("title").asText(), chunk.get("section").asText());
            int start = chunk.get("startChar").asInt();
            int end = chunk.get("endChar").asInt();
            assertEquals(chunk.get("text").asText(), CodePoints.substring(source, start, end));
            assertEquals(chunk.get("text").asText().length(), chunk.get("chars").asInt());
            assertEquals(chunk.get("startLine").asInt(), CodePoints.lineNumber(source, start));
            assertEquals(chunk.get("endLine").asInt(), CodePoints.lineNumber(source, end - 1));
            assertTrue(end - start <= 120);
            assertFalse(chunk.get("text").asText().endsWith("\n"));
        }
        assertEquals(chunks.size(), chunks.stream().map(node -> node.get("id").asText()).distinct().count());
    }

    @Test
    void repeatedRunsAreByteIdentical() throws Exception {
        Map<String, String> files = Map.of("docs/big.md", paragraph("para", 30));
        Path manifest = AnalysisTestSupport.writeCorpus(tmp, files);
        Path first = tmp.resolve("data").resolve("first.jsonl");
        Path second = tmp.resolve("data").resolve("second.jsonl");
        Path firstConfig = writeConfig(300, 60, true, first);
        Path secondConfig = writeConfig(300, 60, true, second);
        assertEquals(0, new FixedChunkCommand().run(new String[]{
                "--config", firstConfig.toString(), "--manifest", manifest.toString()}));
        assertEquals(0, new FixedChunkCommand().run(new String[]{
                "--config", secondConfig.toString(), "--manifest", manifest.toString()}));
        AnalysisTestSupport.assertSameBytes(Files.readAllBytes(first), Files.readAllBytes(second), "fixed output");
        List<JsonNode> chunks = AnalysisTestSupport.readJsonl(first);
        for (int index = 0; index + 1 < chunks.size(); index++) {
            assertEquals(60, chunks.get(index).get("endChar").asInt()
                    - chunks.get(index + 1).get("startChar").asInt());
        }
    }

    @Test
    void missingManifestAndOverwriteManifestAreConfigErrors() throws Exception {
        Path missing = tmp.resolve("missing.json");
        Path config = writeConfig(100, 20, true, tmp.resolve("data").resolve("out.jsonl"));
        CliException missingError = assertThrows(CliException.class,
                () -> new FixedChunkCommand().run(new String[]{
                        "--config", config.toString(), "--manifest", missing.toString()}));
        assertEquals(2, missingError.exitCode());
        assertTrue(missingError.getMessage().contains("manifest is missing"));

        Path manifest = AnalysisTestSupport.writeCorpus(tmp, Map.of("README.md", "# Corpus\n"));
        Path overwrite = writeConfig(100, 20, true, manifest);
        CliException overwriteError = assertThrows(CliException.class,
                () -> new FixedChunkCommand().run(new String[]{
                        "--config", overwrite.toString(), "--manifest", manifest.toString()}));
        assertEquals(2, overwriteError.exitCode());
        assertTrue(overwriteError.getMessage().contains("must not overwrite"));
    }

    @Test
    void p95NearestRankMatchesContract() {
        List<Double> values = java.util.stream.IntStream.rangeClosed(1, 20)
                .mapToObj(value -> (double) value).toList();
        assertEquals(19.0, Metrics.percentileNearestRank(values, 95));
        assertEquals("99.99%", Metrics.formatCoveragePct(0.999866));
        assertEquals("76.7%", Metrics.formatCoveragePct(0.766501));
        assertEquals("100.0%", Metrics.formatCoveragePct(1.0));
        assertEquals("100.0%", Metrics.formatPct(0.999866));
    }

    private static String paragraph(String prefix, int lines) {
        StringBuilder text = new StringBuilder();
        for (int index = 0; index < lines; index++) {
            String line = prefix + " " + String.format("%03d ", index);
            text.append(line).append("x".repeat(Math.max(1, 80 - line.length()))).append('\n');
        }
        return text.toString();
    }

    private Path writeConfig(int window, int overlap, boolean align, Path output) throws IOException {
        com.fasterxml.jackson.databind.node.ObjectNode config = AnalysisTestSupport.MAPPER.createObjectNode();
        config.put("schema_version", 1);
        config.put("strategy", "fixed");
        config.put("window_chars", window);
        config.put("overlap_chars", overlap);
        config.put("chars_unit", "unicode-code-points");
        config.put("newline_alignment", align);
        config.put("newline_alignment_fraction", 0.5);
        config.putObject("corpus").put("manifest", "corpus/manifest.json");
        config.put("output", output.toString());
        config.put("require_exact_slice", true);
        config.put("forbid_synthetic", true);
        Path path = tmp.resolve("fixed-" + window + "-" + overlap + "-" + System.nanoTime() + ".json");
        Files.writeString(path, AnalysisTestSupport.MAPPER.writerWithDefaultPrettyPrinter()
                .writeValueAsString(config));
        return path;
    }
}
