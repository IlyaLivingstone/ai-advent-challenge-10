package com.ilyalivingstone.aiadvent.day21;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.ilyalivingstone.aiadvent.day21.analysis.CompareCommand;
import com.ilyalivingstone.aiadvent.day21.analysis.Metrics;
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
import static org.junit.jupiter.api.Assertions.assertTrue;

class CompareEngineTest {

    @TempDir
    Path tmp;

    private Path corpus;

    private Path corpusWith(Map<String, String> files) throws IOException {
        corpus = AnalysisTestSupport.writeCorpus(tmp, files).getParent();
        return corpus;
    }

    private AnalysisTestSupport.CompareRun run(List<ObjectNode> s1, List<ObjectNode> s2,
                                               Path indexS1, Path indexS2,
                                               boolean strict, boolean noExamples,
                                               String... extra) throws IOException {
        return AnalysisTestSupport.runCompare(tmp, corpus, s1, s2, indexS1, indexS2,
                strict, noExamples, extra);
    }

    @Test
    void p95NearestRankForTwentyChunks() throws Exception {
        corpusWith(Map.of("docs/x.md", "x\n"));
        List<ObjectNode> rows = new ArrayList<>();
        for (int length = 1; length <= 20; length++) {
            rows.add(AnalysisTestSupport.makeChunk("docs/x.md", "x\n",
                    String.format("c%02d", length), null, null,
                    "a".repeat(length), true, null));
        }
        var run = run(rows, rows, null, null, false, true);
        assertEquals(0, run.code());
        JsonNode stats = run.report().path("strategies").path("s1").path("sizes").path("code_points");
        assertEquals(20, stats.path("count").asInt());
        assertEquals(10.5, stats.path("mean").asDouble());
        assertEquals(10.5, stats.path("median").asDouble());
        assertEquals(1, stats.path("min").asInt());
        assertEquals(20, stats.path("max").asInt());
        assertEquals(19, stats.path("p95").asInt());
        assertEquals("nearest-rank", run.report().path("parameters").path("p95").path("method").asText());
    }

    @Test
    void codePointsAndUtf16AreDistinct() throws Exception {
        String source = "😀\n";
        corpusWith(Map.of("docs/emoji.md", source));
        List<ObjectNode> chunks = List.of(AnalysisTestSupport.makeChunk(
                "docs/emoji.md", source, "emoji", 0, 1, null, false, null));
        var run = run(chunks, chunks, null, null, false, true);
        assertEquals(0, run.code());
        JsonNode sizes = run.report().path("strategies").path("s1").path("sizes");
        assertEquals(1, sizes.path("code_points").path("max").asInt());
        assertEquals(2, sizes.path("utf16").path("max").asInt());
        assertEquals(1, run.report().path("strategies").path("s1")
                .path("chars_field_semantics").path("utf16").asInt());
    }

    @Test
    void histogramIsPartitioned() throws Exception {
        corpusWith(Map.of("docs/x.md", "x\n"));
        List<ObjectNode> rows = new ArrayList<>();
        for (int length : List.of(10, 300, 550, 900, 9000)) {
            rows.add(AnalysisTestSupport.makeChunk("docs/x.md", "x\n",
                    "c" + length, null, null, "b".repeat(length), true, null));
        }
        var run = run(rows, rows, null, null, false, true);
        assertEquals(0, run.code());
        JsonNode hist = run.report().path("strategies").path("s1").path("histogram");
        int sum = 0;
        for (JsonNode bucket : hist.path("buckets")) {
            sum += bucket.path("count").asInt();
        }
        assertEquals(5, sum + hist.path("overflow").asInt());
        assertEquals(1, hist.path("buckets").get(0).path("count").asInt());
        assertEquals(1, hist.path("buckets").get(1).path("count").asInt());
        assertEquals(1, hist.path("buckets").get(2).path("count").asInt());
        assertEquals(1, hist.path("buckets").get(4).path("count").asInt());
        assertEquals(1, hist.path("buckets").get(hist.path("buckets").size() - 1).path("count").asInt());
        assertEquals(0, hist.path("overflow").asInt());
    }

    @Test
    void overlapCoverageAndExactDuplicatesAreCounted() throws Exception {
        String source = "0123456789".repeat(10);
        corpusWith(Map.of("docs/plain.md", source));
        List<ObjectNode> chunks = List.of(
                AnalysisTestSupport.makeChunk("docs/plain.md", source, "left", 0, 60, null, false, null),
                AnalysisTestSupport.makeChunk("docs/plain.md", source, "right", 40, 100, null, false, null));
        var run = run(chunks, chunks, null, null, false, true);
        assertEquals(0, run.code());
        JsonNode coverage = run.report().path("strategies").path("s1").path("coverage");
        assertEquals(100, coverage.path("source_chars").asInt());
        assertEquals(100, coverage.path("covered_chars").asInt());
        assertEquals(1.0, coverage.path("coverage").asDouble());
        assertEquals(120, coverage.path("chunk_chars").asInt());
        assertEquals(20, coverage.path("overlap_chars").asInt());
        assertEquals(20.0 / 120.0, coverage.path("overlap_ratio").asDouble(), 1e-6);

        List<ObjectNode> duplicates = List.of(
                AnalysisTestSupport.makeChunk("docs/plain.md", source, "a", 0, 100, null, false, null),
                AnalysisTestSupport.makeChunk("docs/plain.md", source, "b", 0, 100, null, false, null));
        var duplicateRun = run(duplicates, duplicates, null, null, false, true);
        JsonNode duplication = duplicateRun.report().path("strategies").path("s1").path("duplication");
        assertEquals(1, duplication.path("groups").asInt());
        assertEquals(2, duplication.path("records_in_groups").asInt());
    }

    @Test
    void syntheticSummaryIsExcludedFromExactSlices() throws Exception {
        String source = "Real source text. More text.\n";
        corpusWith(Map.of("docs/real.md", source));
        List<ObjectNode> chunks = List.of(AnalysisTestSupport.makeChunk(
                "docs/real.md", source, "summary", null, null,
                "Synthetic class summary that is not a source slice.", true, null));
        var run = run(chunks, chunks, null, null, false, true);
        assertEquals(0, run.code());
        JsonNode strategy = run.report().path("strategies").path("s1");
        assertEquals(1, strategy.path("counts").path("synthetic").asInt());
        assertEquals(0, strategy.path("counts").path("aligned").asInt());
        assertEquals(0, strategy.path("coverage").path("coverage").asDouble());
        assertEquals(1, strategy.path("context_loss").path("excluded_synthetic").asInt());
    }

    @Test
    void sentenceBreakAndCleanBoundary() throws Exception {
        String source = "Alpha beta gamma. Delta epsilon zeta continues. Eta theta.\n";
        corpusWith(Map.of("docs/prose.md", source));
        int inside = source.indexOf("epsilon");
        int clean = source.indexOf("Delta");
        List<ObjectNode> chunks = List.of(
                AnalysisTestSupport.makeChunk("docs/prose.md", source, "break", inside, source.length(), null, false, null),
                AnalysisTestSupport.makeChunk("docs/prose.md", source, "clean", clean, source.length(), null, false, null));
        var run = run(chunks, chunks, null, null, false, true);
        assertEquals(0, run.code());
        JsonNode kind = run.report().path("strategies").path("s1")
                .path("boundaries").path("kinds").path("sentence");
        assertEquals(1, kind.path("breaks").asInt());
        assertTrue(kind.path("eligible_boundaries").asInt() >= 2);
        assertEquals(1, kind.path("chunks_with_break").asInt());
    }

    @Test
    void javaMethodBreakAndCleanBoundary() throws Exception {
        String source = "class Sample {\n"
                + "    int value;\n\n"
                + "    int add(int a, int b) {\n"
                + "        int sum = a + b;\n"
                + "        return sum;\n"
                + "    }\n\n"
                + "    void reset() {\n"
                + "        this.value = 0;\n"
                + "    }\n"
                + "}\n";
        corpusWith(Map.of("src/Sample.java", source));
        int inside = lineStart(source, source.indexOf("return sum"));
        int clean = lineStart(source, source.indexOf("void reset"));
        List<ObjectNode> chunks = List.of(
                AnalysisTestSupport.makeChunk("src/Sample.java", source, "inside", inside, source.length(), null, false, null),
                AnalysisTestSupport.makeChunk("src/Sample.java", source, "clean", clean, source.length(), null, false, null));
        var run = run(chunks, chunks, null, null, false, true);
        assertEquals(0, run.code());
        JsonNode kind = run.report().path("strategies").path("s1")
                .path("boundaries").path("kinds").path("java_method");
        assertEquals(1, kind.path("breaks").asInt());
        assertEquals(2, kind.path("constructs").asInt());
    }

    @Test
    void markdownTableBreak() throws Exception {
        String source = "Intro.\n\n| a | b |\n|---|---|\n| 1 | 2 |\n| 3 | 4 |\n\nOutro.\n";
        corpusWith(Map.of("docs/table.md", source));
        int inside = lineStart(source, source.indexOf("| 3 | 4 |"));
        int clean = lineStart(source, source.indexOf("Outro"));
        List<ObjectNode> chunks = List.of(
                AnalysisTestSupport.makeChunk("docs/table.md", source, "inside", inside, source.length(), null, false, null),
                AnalysisTestSupport.makeChunk("docs/table.md", source, "clean", clean, source.length(), null, false, null));
        var run = run(chunks, chunks, null, null, false, true);
        JsonNode kind = run.report().path("strategies").path("s1")
                .path("boundaries").path("kinds").path("markdown_table");
        assertEquals(1, kind.path("breaks").asInt());
        assertEquals(1, kind.path("constructs").asInt());
    }

    @Test
    void markdownListBreak() throws Exception {
        String source = "Intro.\n\n- one\n- two\n- three\n\nOutro.\n";
        corpusWith(Map.of("docs/list.md", source));
        int inside = lineStart(source, source.indexOf("- two"));
        int clean = lineStart(source, source.indexOf("Outro"));
        List<ObjectNode> chunks = List.of(
                AnalysisTestSupport.makeChunk("docs/list.md", source, "inside", inside, source.length(), null, false, null),
                AnalysisTestSupport.makeChunk("docs/list.md", source, "clean", clean, source.length(), null, false, null));
        var run = run(chunks, chunks, null, null, false, true);
        JsonNode kind = run.report().path("strategies").path("s1")
                .path("boundaries").path("kinds").path("markdown_list");
        assertEquals(1, kind.path("breaks").asInt());
        assertEquals(1, kind.path("constructs").asInt());
    }

    @Test
    void docContextLossIsCompensatedByMetadata() throws Exception {
        String source = "# Heading\n\nFirst sentence. Second sentence continues here.\n\n"
                + "Another paragraph.\n";
        corpusWith(Map.of("docs/doc.md", source));
        int compensatedStart = source.indexOf("Another");
        int lostStart = source.indexOf("sentence continues");
        List<ObjectNode> chunks = List.of(
                AnalysisTestSupport.makeChunk("docs/doc.md", source, "compensated",
                        compensatedStart, source.length(), null, false,
                        AnalysisTestSupport.map("title", "Document title", "section", "Heading")),
                AnalysisTestSupport.makeChunk("docs/doc.md", source, "lost",
                        lostStart, source.length(), null, false, null));
        var run = run(chunks, chunks, null, null, false, true);
        JsonNode loss = run.report().path("strategies").path("s1").path("context_loss");
        assertEquals(2, loss.path("doc").path("eligible").asInt());
        assertEquals(2, loss.path("doc").path("text_loss").asInt());
        assertEquals(1, loss.path("doc").path("effective_loss").asInt());
        assertEquals(1, loss.path("doc").path("heading_compensated").asInt());
        assertEquals(1, loss.path("doc").path("sentence_start_missing").asInt());
        assertEquals(1, loss.path("compensated_chunks").asInt());
    }

    @Test
    void javaDeclarationLossIsCompensatedBySymbol() throws Exception {
        String source = "class Sample {\n"
                + "    int add(int a, int b) {\n"
                + "        int sum = a + b;\n"
                + "        return sum;\n"
                + "    }\n\n"
                + "    void reset() {\n"
                + "        this.value = 0;\n"
                + "    }\n"
                + "}\n";
        corpusWith(Map.of("src/Sample.java", source));
        int first = lineStart(source, source.indexOf("int sum"));
        int second = lineStart(source, source.indexOf("this.value"));
        List<ObjectNode> chunks = List.of(
                AnalysisTestSupport.makeChunk("src/Sample.java", source, "with-symbol", first,
                        source.length(), null, false,
                        AnalysisTestSupport.map("symbol", "Sample#add", "fqn", "Sample#add(int,int)")),
                AnalysisTestSupport.makeChunk("src/Sample.java", source, "without-symbol",
                        second, source.length(), null, false, null));
        var run = run(chunks, chunks, null, null, false, true);
        JsonNode loss = run.report().path("strategies").path("s1").path("context_loss");
        assertEquals(2, loss.path("code").path("eligible").asInt());
        assertEquals(2, loss.path("code").path("text_loss").asInt());
        assertEquals(1, loss.path("code").path("effective_loss").asInt());
        assertEquals(1, loss.path("code").path("declaration_compensated").asInt());
    }

    @Test
    void effectiveLossNeverExceedsTextLoss() throws Exception {
        String source = "# H\n\nOne. Two.\n";
        corpusWith(Map.of("docs/doc.md", source));
        List<ObjectNode> chunks = List.of(AnalysisTestSupport.makeChunk(
                "docs/doc.md", source, "x", source.indexOf("Two"), source.length(), null, false, null));
        var run = run(chunks, chunks, null, null, false, true);
        JsonNode loss = run.report().path("strategies").path("s1").path("context_loss");
        assertTrue(loss.path("effective_loss").path("chunks").asInt()
                <= loss.path("text_loss").path("chunks").asInt());
    }

    @Test
    void vectorsJsonlIsCrossCheckedAndSemanticMetricAvailable() throws Exception {
        String source = "Alpha beta. Gamma delta. Epsilon zeta.\n";
        corpusWith(Map.of("docs/prose.md", source));
        List<ObjectNode> chunks = List.of(
                AnalysisTestSupport.makeChunk("docs/prose.md", source, "a", 0, source.indexOf("Gamma"), null, false, null),
                AnalysisTestSupport.makeChunk("docs/prose.md", source, "b", source.indexOf("Gamma"), source.length(), null, false, null));
        Path index = writeIndex(tmp.resolve("index-s1"), "a", "b");
        var run = run(chunks, chunks, index, index, false, true);
        assertEquals(0, run.code());
        JsonNode payload = run.report().path("strategies").path("s1").path("index");
        assertTrue(payload.path("available").asBoolean());
        assertEquals("vectors.jsonl", payload.path("vectors_source").asText());
        assertEquals(2, payload.path("cross_check").path("vector_ids").asInt());
        assertEquals(0, payload.path("cross_check").path("missing_vectors_count").asInt());
        assertTrue(payload.path("cross_check").path("dim_match").asBoolean());
        JsonNode semantic = run.report().path("strategies").path("s1").path("semantic_context_loss");
        assertTrue(semantic.path("available").asBoolean());
        assertEquals(2, semantic.path("chunks").asInt());
    }

    @Test
    void coverageRoundingAndTwoBasesAreReported() throws Exception {
        String marker = "<!-- page: 1 -->\n";
        String source = "Alpha beta.\n" + marker + "Gamma delta.\n";
        corpusWith(Map.of("docs/prose.md", source));
        JsonNode manifest = AnalysisTestSupport.MAPPER.readTree(Files.readString(corpus.resolve("manifest.json")));
        ((ObjectNode) manifest).putObject("totals").put("chars", source.length() - marker.length());
        Files.writeString(corpus.resolve("manifest.json"),
                AnalysisTestSupport.MAPPER.writerWithDefaultPrettyPrinter().writeValueAsString(manifest));
        List<ObjectNode> chunks = List.of(AnalysisTestSupport.makeChunk(
                "docs/prose.md", source, "only", 0, source.length() - 1, null, false, null));
        var run = run(chunks, chunks, null, null, false, true);
        assertEquals(0, run.code());
        JsonNode coverage = run.report().path("strategies").path("s2").path("coverage");
        assertEquals(source.length(), coverage.path("source_chars").asInt());
        assertEquals(source.length() - marker.length(), coverage.path("manifest_chars").asInt());
        assertEquals(marker.length(), coverage.path("page_marker_chars").asInt());
        assertEquals(1, coverage.path("page_markers").asInt());
        assertEquals(source.length() - 1, coverage.path("covered_chars").asInt());
        assertEquals(1, coverage.path("uncovered_chars").asInt());
        assertEquals(1, coverage.path("uncovered_trailing_newline_chars").asInt());
        assertEquals(0, coverage.path("uncovered_other_chars").asInt());
        assertEquals(Metrics.formatCoveragePct(coverage.path("coverage").asDouble()),
                coverage.path("coverage_display").asText());
        String markdown = Files.readString(run.out().resolve("report.md"));
        for (String phrase : List.of("Почему у покрытия две базы", "manifest totals.chars",
                "page: N", "завершающих")) {
            assertTrue(markdown.contains(phrase), phrase);
        }
        assertEquals("99.99%", Metrics.formatCoveragePct(0.999866));
    }

    @Test
    void privateExcerptAppearsOnlyInIgnoredExamples() throws Exception {
        String marker = "PRIVATE_MARKER_123";
        String source = "Alpha beta " + marker + " gamma. Delta continues here.\n";
        corpusWith(Map.of("docs/prose.md", source));
        List<ObjectNode> chunks = List.of(AnalysisTestSupport.makeChunk(
                "docs/prose.md", source, "break", source.indexOf(marker), source.length(), null, false, null));
        var run = run(chunks, chunks, null, null, false, false);
        assertEquals(0, run.code());
        assertFalse(Files.readString(run.out().resolve("report.json")).contains(marker));
        assertFalse(Files.readString(run.out().resolve("report.md")).contains(marker));
        assertFalse(Files.readString(run.out().resolve("violations_audit.csv")).contains(marker));
        StringBuilder examples = new StringBuilder();
        for (Path path : Files.list(run.out().resolve("examples")).sorted().toList()) {
            examples.append(Files.readString(path));
        }
        assertTrue(examples.toString().contains(marker));
    }

    @Test
    void manualAuditVerdictsSurviveRebuildAndStaleRowsAreDropped() throws Exception {
        String source = "Alpha beta gamma. Delta epsilon continues here.\n";
        corpusWith(Map.of("docs/prose.md", source));
        List<ObjectNode> chunks = List.of(AnalysisTestSupport.makeChunk(
                "docs/prose.md", source, "break", source.indexOf("epsilon"), source.length(), null, false, null));
        var first = run(chunks, chunks, null, null, false, true);
        Path audit = first.out().resolve("violations_audit.csv");
        List<String> lines = new ArrayList<>(Files.readAllLines(audit));
        assertTrue(lines.size() > 1);
        String[] fields = lines.get(1).split(",", -1);
        String violationId = fields[0];
        String chunkId = fields[3];
        String kind = fields[2];
        String offset = fields[7];
        String role = fields[9];
        assertTrue(lines.get(1).endsWith(",,,"));
        lines.set(1, lines.get(1).substring(0, lines.get(1).length() - 3)
                + ",true_break,false,split inside a sentence");
        Files.write(audit, lines);

        var second = run(chunks, chunks, null, null, false, true);
        List<String> rebuilt = Files.readAllLines(second.out().resolve("violations_audit.csv"));
        String rebuiltLine = rebuilt.stream().filter(line -> line.startsWith(violationId + ","))
                .findFirst().orElseThrow();
        assertTrue(rebuiltLine.contains("true_break"));
        assertTrue(rebuiltLine.contains("split inside a sentence"));

        ObjectNode decisions = AnalysisTestSupport.MAPPER.createObjectNode();
        decisions.put("schema_version", 1);
        ObjectNode decision = decisions.putObject("decisions").putObject(violationId);
        decision.put("chunk_id", chunkId);
        decision.put("kind", kind);
        decision.put("boundary_offset", Integer.parseInt(offset));
        decision.put("boundary_role", role);
        decision.put("manual_verdict", "true_break");
        decision.put("is_false_positive", "false");
        decision.put("notes", "restored from audit_decisions.json");
        Files.writeString(second.out().resolve("audit_decisions.json"),
                AnalysisTestSupport.MAPPER.writeValueAsString(decisions));
        Files.delete(audit);
        var third = run(chunks, chunks, null, null, false, true);
        String restored = Files.readAllLines(third.out().resolve("violations_audit.csv")).stream()
                .filter(line -> line.startsWith(violationId + ",")).findFirst().orElseThrow();
        assertTrue(restored.contains("restored from audit_decisions.json"));

        Files.delete(third.out().resolve("audit_decisions.json"));
        List<ObjectNode> renamed = List.of(AnalysisTestSupport.makeChunk(
                "docs/prose.md", source, "other-chunk", source.indexOf("epsilon"),
                source.length(), null, false, null));
        var fourth = run(renamed, renamed, null, null, false, true);
        String stale = Files.readAllLines(fourth.out().resolve("violations_audit.csv")).stream()
                .filter(line -> line.startsWith(violationId + ",")).findFirst().orElseThrow();
        assertTrue(stale.endsWith(",,,"));
    }

    @Test
    void reportsAreByteDeterministic() throws Exception {
        String source = "Alpha beta. Gamma delta. Epsilon zeta.\n";
        corpusWith(Map.of("docs/prose.md", source));
        List<ObjectNode> chunks = List.of(
                AnalysisTestSupport.makeChunk("docs/prose.md", source, "a", 0, source.indexOf("Gamma"), null, false, null),
                AnalysisTestSupport.makeChunk("docs/prose.md", source, "b", source.indexOf("Gamma"), source.length(), null, false, null));
        var first = run(chunks, chunks, null, null, false, false);
        Map<String, byte[]> snapshot = new LinkedHashMap<>();
        for (String name : List.of("report.json", "report.md", "violations_audit.csv")) {
            snapshot.put(name, Files.readAllBytes(first.out().resolve(name)));
        }
        Map<String, byte[]> exampleSnapshot = new LinkedHashMap<>();
        for (Path path : Files.list(first.out().resolve("examples")).sorted().toList()) {
            exampleSnapshot.put(path.getFileName().toString(), Files.readAllBytes(path));
        }
        var second = run(chunks, chunks, null, null, false, false);
        assertEquals(0, first.code());
        assertEquals(0, second.code());
        for (Map.Entry<String, byte[]> entry : snapshot.entrySet()) {
            assertTrue(java.util.Arrays.equals(entry.getValue(),
                    Files.readAllBytes(second.out().resolve(entry.getKey()))), entry.getKey());
        }
        for (Map.Entry<String, byte[]> entry : exampleSnapshot.entrySet()) {
            assertTrue(java.util.Arrays.equals(entry.getValue(),
                    Files.readAllBytes(second.out().resolve("examples").resolve(entry.getKey()))),
                    entry.getKey());
        }
    }

    @Test
    void noExamplesFlagWritesNoExamplesDirectory() throws Exception {
        String source = "Alpha beta gamma. Delta.\n";
        corpusWith(Map.of("docs/prose.md", source));
        List<ObjectNode> chunks = List.of(AnalysisTestSupport.makeChunk(
                "docs/prose.md", source, "x", source.indexOf("gamma"), source.length(), null, false, null));
        var run = run(chunks, chunks, null, null, false, true);
        assertFalse(Files.exists(run.out().resolve("examples")));
    }

    @Test
    void strictRequiresCompleteIndexAndVectors() throws Exception {
        String source = "Alpha beta. Gamma delta.\n";
        corpusWith(Map.of("docs/prose.md", source));
        List<ObjectNode> chunks = List.of(
                AnalysisTestSupport.makeChunk("docs/prose.md", source, "a", 0, source.indexOf("Gamma"), null, false, null),
                AnalysisTestSupport.makeChunk("docs/prose.md", source, "b", source.indexOf("Gamma"), source.length(), null, false, null));
        Path index = writeIndex(tmp.resolve("strict-index"), "a", "b");
        var complete = run(chunks, chunks, index, index, true, true);
        assertEquals(0, complete.code());
        assertEquals(0, complete.report().path("strategies").path("s1")
                .path("strict_issues").size());
        var missing = run(chunks, chunks, null, null, true, true);
        assertEquals(1, missing.code());
    }

    // ------------------------------------------------------------------

    private Path writeIndex(Path directory, String... ids) throws IOException {
        Files.createDirectories(directory);
        ObjectNode meta = AnalysisTestSupport.MAPPER.createObjectNode();
        meta.put("dim", 4);
        meta.put("embedder", "synthetic");
        meta.put("maxTokens", 512);
        meta.put("chunks", ids.length);
        Files.writeString(directory.resolve("index-meta.json"),
                AnalysisTestSupport.MAPPER.writeValueAsString(meta));
        StringBuilder vectors = new StringBuilder();
        for (int index = 0; index < ids.length; index++) {
            double[] vector = new double[4];
            vector[index % 4] = 1.0;
            ObjectNode row = AnalysisTestSupport.MAPPER.createObjectNode();
            row.put("chunk_id", ids[index]);
            row.put("dim", 4);
            var array = row.putArray("vector");
            for (double value : vector) {
                array.add(value);
            }
            vectors.append(AnalysisTestSupport.MAPPER.writeValueAsString(row)).append('\n');
        }
        Files.writeString(directory.resolve("vectors.jsonl"), vectors.toString());
        return directory;
    }

    private static int lineStart(String source, int offset) {
        return source.lastIndexOf('\n', Math.max(0, offset - 1)) + 1;
    }
}
