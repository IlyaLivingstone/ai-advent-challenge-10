package com.ilyalivingstone.aiadvent.day21;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.ilyalivingstone.aiadvent.day21.analysis.AddMetaCommand;
import com.ilyalivingstone.aiadvent.day21.analysis.CodePoints;
import com.ilyalivingstone.aiadvent.day21.analysis.FixedChunkCommand;
import com.ilyalivingstone.aiadvent.day21.analysis.ValidateCommand;
import com.ilyalivingstone.aiadvent.day21.cli.CliException;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.PrintStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.function.Consumer;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

class ValidateCommandTest {

    @TempDir
    Path tmp;

    private static final String README = "# Corpus\nintro with 😀 emoji\nsecond line\n";
    private static final String ARTICLE = "# Article\n\n"
            + "| module | port |\n|---|---|\n| transport | 8081 |\n| core | 8082 |\n\n"
            + "## Section\n\n"
            + "- first list item with text\n"
            + "- second list item with text\n";
    private static final String JAVA = "class Example {\n  void run() {\n    call();\n  }\n}\n";
    private static final String PRIVATE_KEY =
            "-----BEGIN RSA PRIVATE KEY-----\nsynthetic-not-a-key\n"
                    + "-----END RSA PRIVATE KEY-----\n";

    private Path manifest;
    private Path valid;
    private Path config;

    private void buildValidFile() throws Exception {
        Map<String, String> files = new LinkedHashMap<>();
        files.put("README.md", README);
        files.put("docs/article.md", ARTICLE);
        files.put("src/main/java/Example.java", JAVA);
        manifest = AnalysisTestSupport.writeCorpus(tmp, files);
        Path raw = tmp.resolve("data").resolve("s2-raw.jsonl");
        Path fixedConfig = tmp.resolve("fixed.json");
        ObjectNode fixed = AnalysisTestSupport.MAPPER.createObjectNode();
        fixed.put("schema_version", 1);
        fixed.put("strategy", "fixed");
        fixed.put("window_chars", 90);
        fixed.put("overlap_chars", 20);
        fixed.put("chars_unit", "unicode-code-points");
        fixed.put("newline_alignment", true);
        fixed.put("newline_alignment_fraction", 0.5);
        fixed.putObject("corpus").put("manifest", manifest.toString());
        fixed.put("output", raw.toString());
        fixed.put("require_exact_slice", true);
        fixed.put("forbid_synthetic", true);
        Files.writeString(fixedConfig, AnalysisTestSupport.MAPPER.writerWithDefaultPrettyPrinter()
                .writeValueAsString(fixed));
        assertEquals(0, new FixedChunkCommand().run(new String[]{
                "--config", fixedConfig.toString(), "--manifest", manifest.toString()}));
        valid = tmp.resolve("data").resolve("s2-chunks.jsonl");
        assertEquals(0, new AddMetaCommand().run(new String[]{
                "--strategy", "s2", "--in", raw.toString(), "--out", valid.toString(),
                "--manifest", manifest.toString()}));

        config = tmp.resolve("validation.json");
        ObjectNode configNode = AnalysisTestSupport.MAPPER.createObjectNode();
        configNode.put("schema_version", 1);
        ArrayNode excludes = configNode.putArray("exclude_patterns");
        for (String pattern : List.of("raw/**", "target/**", ".env*", "**/*.pem")) {
            excludes.add(pattern);
        }
        Files.writeString(config, AnalysisTestSupport.MAPPER.writerWithDefaultPrettyPrinter()
                .writeValueAsString(configNode));
    }

    @Test
    void validFilePassesAndJsonSummaryIsCoherent() throws Exception {
        buildValidFile();
        Run run = runValidator(valid);
        assertEquals(0, run.code(), run.output());
        assertTrue(run.output().contains("[ok] all checks passed"));
        assertTrue(run.output().contains("files=3/3"));
        assertTrue(run.output().contains("synthetic=0"));

        Run json = runValidator(valid, "--json");
        assertEquals(0, json.code());
        JsonNode summary = AnalysisTestSupport.MAPPER.readTree(json.output());
        int expected = AnalysisTestSupport.readJsonl(valid).size();
        assertEquals(expected, summary.get("chunks").asInt());
        assertEquals(expected, summary.get("unique_ids").asInt());
        assertEquals(3, summary.get("files").asInt());
        assertEquals(0, summary.get("errors").size());

        assertEquals(0, runValidator(valid, "--same-files", valid.toString()).code());
    }

    @Test
    void missingAndDuplicateFieldsAreRejected() throws Exception {
        buildValidFile();
        Run missing = runValidator(mutated(records -> records.get(0).remove("source")));
        assertEquals(1, missing.code());
        assertTrue(missing.output().contains("missing required field(s): source"));

        Run duplicate = runValidator(mutated(records -> records.add(records.get(0).deepCopy())));
        assertEquals(1, duplicate.code());
        assertTrue(duplicate.output().contains("duplicate chunk id"));

        Run chunkId = runValidator(mutated(records ->
                records.get(0).put("chunk_id", "0".repeat(16))));
        assertTrue(chunkId.output().contains("must equal id"));

        Run file = runValidator(mutated(records -> records.get(0).put("file", "docs/other.md")));
        assertTrue(file.output().contains("must equal path"));
    }

    @Test
    void charsLinesAndOffsetsAreCheckedPrecisely() throws Exception {
        buildValidFile();
        Run chars = runValidator(mutated(records -> {
            for (ObjectNode record : records) {
                if (record.get("text").asText().contains("😀")) {
                    record.put("chars", CodePoints.length(record.get("text").asText()));
                    break;
                }
            }
        }));
        assertEquals(1, chars.code());
        assertTrue(chars.output().contains("UTF-16 code-unit length"));

        Run lines = runValidator(mutated(records ->
                records.get(0).put("lines", (records.get(0).get("startLine").asInt() + 1)
                        + "-" + (records.get(0).get("endLine").asInt() + 1))));
        assertTrue(lines.output().contains("does not match startLine/endLine"));

        Run offsets = runValidator(mutated(records -> {
            ObjectNode record = records.get(0);
            record.put("startChar", record.get("startChar").asInt() + 1);
            record.put("endChar", record.get("endChar").asInt() + 1);
        }));
        assertTrue(offsets.output().contains("text does not equal source["));

        Run dropped = runValidator(mutated(records -> {
            records.get(0).remove("startChar");
            records.get(0).remove("endChar");
        }));
        assertTrue(dropped.output().contains("must carry integer startChar/endChar"));
    }

    @Test
    void pathsSourceAndUnitAreValidated() throws Exception {
        buildValidFile();
        Run absolute = runValidator(mutated(records -> {
            records.get(0).put("path", "/abs/README.md");
            records.get(0).put("file", "/abs/README.md");
        }));
        assertTrue(absolute.output().contains("is absolute"));

        Run unknown = runValidator(mutated(records -> {
            records.get(0).put("path", "docs/unknown.md");
            records.get(0).put("file", "docs/unknown.md");
        }));
        assertTrue(unknown.output().contains("is not a document of the corpus manifest"));

        Run source = runValidator(mutated(records -> records.get(0).put("source", "code")));
        assertTrue(source.output().contains("does not match the manifest source_type"));

        Run unit = runValidator(mutated(records -> records.get(0).put("unit", "other-unit")));
        assertTrue(unit.output().contains("is not the corpus unit"));

        Run missingDoc = runValidator(mutated(records ->
                records.removeIf(record -> record.get("path").asText().equals("docs/article.md"))));
        assertTrue(missingDoc.output().contains("corpus documents without chunks"));
    }

    @Test
    void syntheticRulesAndSecretSignaturesAreChecked() throws Exception {
        buildValidFile();
        Run passing = runValidator(mutated(records -> makeSynthetic(records.get(0))));
        assertEquals(0, passing.code(), passing.output());
        assertTrue(passing.output().contains("synthetic=1"));

        Run withOffsets = runValidator(mutated(records -> {
            makeSynthetic(records.get(0));
            records.get(0).put("startChar", 0);
            records.get(0).put("endChar", 10);
        }));
        assertTrue(withOffsets.output().contains("must not carry startChar/endChar"));

        Run noReason = runValidator(mutated(records -> {
            makeSynthetic(records.get(0));
            records.get(0).remove("synthetic_reason");
        }));
        assertTrue(noReason.output().contains("synthetic_reason"));

        Run exactClaim = runValidator(mutated(records -> {
            makeSynthetic(records.get(0));
            records.get(0).put("exact_slice", true);
        }));
        assertTrue(exactClaim.output().contains("must not claim exact_slice"));

        Run outside = runValidator(mutated(records -> {
            makeSynthetic(records.get(0));
            records.get(0).put("startLine", 100);
            records.get(0).put("endLine", 100);
            records.get(0).put("lines", "100-100");
        }));
        assertTrue(outside.output().contains("is outside the document"));

        Run secret = runValidator(mutated(records -> {
            ObjectNode record = records.get(0);
            record.put("synthetic", true);
            record.put("exact_slice", false);
            record.put("synthetic_reason", "test-summary");
            record.remove(List.of("startChar", "endChar"));
            record.put("text", PRIVATE_KEY);
            record.put("chars", PRIVATE_KEY.length());
        }));
        assertTrue(secret.output().contains("forbidden signature: private-key"));
    }

    @Test
    void sameFilesMismatchIsReported() throws Exception {
        buildValidFile();
        Path other = tmp.resolve("data").resolve("other.jsonl");
        List<ObjectNode> records = records();
        records.removeIf(record -> record.get("path").asText().equals("docs/article.md"));
        AnalysisTestSupport.writeJsonl(other, records);
        Run run = runValidator(valid, "--same-files", other.toString());
        assertEquals(1, run.code());
        assertTrue(run.output().contains("files only in"));
    }

    @Test
    void forbiddenPathsAreRejected() throws Exception {
        buildValidFile();
        Map<String, String> files = new LinkedHashMap<>();
        files.put("README.md", README);
        files.put("docs/article.md", ARTICLE);
        files.put("src/main/java/Example.java", JAVA);
        files.put("raw/leak.md", "raw note\n");
        files.put("target/generated.md", "generated note\n");
        Path forbiddenCorpus = AnalysisTestSupport.writeCorpus(tmp.resolve("forbidden"), files);
        Path raw = tmp.resolve("forbidden-data").resolve("s2-raw.jsonl");
        Path fixedConfig = tmp.resolve("forbidden-fixed.json");
        ObjectNode fixed = AnalysisTestSupport.MAPPER.createObjectNode();
        fixed.put("schema_version", 1);
        fixed.put("strategy", "fixed");
        fixed.put("window_chars", 90);
        fixed.put("overlap_chars", 20);
        fixed.put("chars_unit", "unicode-code-points");
        fixed.put("newline_alignment", true);
        fixed.put("newline_alignment_fraction", 0.5);
        fixed.putObject("corpus").put("manifest", forbiddenCorpus.toString());
        fixed.put("output", raw.toString());
        fixed.put("require_exact_slice", true);
        fixed.put("forbid_synthetic", true);
        Files.writeString(fixedConfig, AnalysisTestSupport.MAPPER.writerWithDefaultPrettyPrinter()
                .writeValueAsString(fixed));
        assertEquals(0, new FixedChunkCommand().run(new String[]{
                "--config", fixedConfig.toString(), "--manifest", forbiddenCorpus.toString()}));
        Path chunks = tmp.resolve("forbidden-data").resolve("s2-chunks.jsonl");
        assertEquals(0, new AddMetaCommand().run(new String[]{
                "--strategy", "s2", "--in", raw.toString(), "--out", chunks.toString(),
                "--manifest", forbiddenCorpus.toString()}));
        Run run = runValidatorRaw(new String[]{
                chunks.toString(), "--manifest", forbiddenCorpus.toString(),
                "--config", config.toString()});
        assertEquals(1, run.code());
        assertTrue(run.output().contains("matches the excluded pattern"));
        assertTrue(run.output().contains("raw/leak.md"));
        assertTrue(run.output().contains("target/generated.md"));
    }

    @Test
    void brokenJsonAndEmptyFileAreReported() throws Exception {
        buildValidFile();
        Path broken = tmp.resolve("broken.jsonl");
        Files.writeString(broken, "{\"id\": \"x\"\n");
        Run invalid = runValidator(broken);
        assertEquals(1, invalid.code());
        assertTrue(invalid.output().contains("invalid JSON"));

        Path empty = tmp.resolve("empty.jsonl");
        Files.writeString(empty, "");
        Run emptyRun = runValidator(empty);
        assertEquals(1, emptyRun.code());
        assertTrue(emptyRun.output().contains("chunk file is empty"));
    }

    @Test
    void missingInputsAreConfigurationErrors() throws Exception {
        buildValidFile();
        CliException missing = assertThrows(CliException.class,
                () -> runValidatorRaw(tmp.resolve("missing.jsonl").toString()));
        assertEquals(2, missing.exitCode());
        assertTrue(missing.getMessage().contains("chunk file is missing"));
    }

    // ------------------------------------------------------------------

    private Run runValidator(Path chunks) {
        return runValidator(chunks, new String[0]);
    }

    private Run runValidator(Path chunks, String... extra) {
        List<String> args = new ArrayList<>();
        args.add(chunks.toString());
        args.add("--manifest");
        args.add(manifest.toString());
        args.add("--config");
        args.add(config.toString());
        args.addAll(List.of(extra));
        return runValidatorRaw(args.toArray(String[]::new));
    }

    private static Run runValidatorRaw(String... args) {
        PrintStream previous = System.out;
        ByteArrayOutputStream buffer = new ByteArrayOutputStream();
        try {
            System.setOut(new PrintStream(buffer, true, StandardCharsets.UTF_8));
            int code = new ValidateCommand().run(args);
            return new Run(code, buffer.toString(StandardCharsets.UTF_8));
        } finally {
            System.setOut(previous);
        }
    }

    private record Run(int code, String output) {
    }

    private List<ObjectNode> records() throws IOException {
        List<ObjectNode> records = new ArrayList<>();
        for (JsonNode node : AnalysisTestSupport.readJsonl(valid)) {
            records.add((ObjectNode) node);
        }
        return records;
    }

    private Path mutated(Consumer<List<ObjectNode>> mutation) throws IOException {
        List<ObjectNode> records = records();
        mutation.accept(records);
        Path path = tmp.resolve("data").resolve("mutated-" + System.nanoTime() + ".jsonl");
        AnalysisTestSupport.writeJsonl(path, records);
        return path;
    }

    private static void makeSynthetic(ObjectNode record) {
        record.put("synthetic", true);
        record.put("exact_slice", false);
        record.put("synthetic_reason", "test-summary");
        record.remove(List.of("startChar", "endChar"));
    }
}
