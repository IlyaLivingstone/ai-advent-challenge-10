package com.ilyalivingstone.aiadvent.day21.analysis;

import com.fasterxml.jackson.databind.JsonNode;
import com.ilyalivingstone.aiadvent.day21.corpus.SecretScanner;
import com.ilyalivingstone.aiadvent.day21.corpus.GlobPattern;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import java.util.TreeSet;

/**
 * Валидатор JSONL нарезки Day 21.
 *
 * <p>Проверяет контракт полей, уникальность id, exact-slice в code points,
 * UTF-16 {@code chars}, synthetic-маркеры без offsets, покрытие всех документов
 * манифеста, исключённые пути, секретоподобные подписи и (опционально)
 * одинаковый набор файлов у двух стратегий.</p>
 */
public final class CourseValidator {

    public static final List<String> DEFAULT_EXCLUDES = List.of(
            "raw/**",
            "**/raw/**",
            ".git",
            ".git/**",
            "**/.git/**",
            "target/**",
            "src/test/**",
            "src/main/resources/**",
            "files/**",
            "**/node_modules/**",
            ".env*",
            "**/*.pem",
            "**/*.key",
            "**/*.p12",
            "**/*.pfx");

    private static final List<String> REQUIRED_FIELDS = List.of(
            "id", "path", "lines", "startLine", "endLine", "type", "symbolKind", "title",
            "chars", "text", "source", "file", "section", "chunk_id", "strategy", "synthetic");
    private static final List<String> STRING_FIELDS = List.of(
            "id", "path", "lines", "type", "symbolKind", "title", "chunk_id", "strategy",
            "source", "file", "section");
    private static final Set<String> NULLABLE_STRING_FIELDS = Set.of(
            "branch", "commitSha", "shortCommitSha", "commitDate", "symbol", "fqn",
            "lastCommit", "lastCommitDate", "note", "repo", "unit", "synthetic_reason");
    private static final Set<String> RECORD_TYPES = Set.of("doc", "code");
    private static final Set<String> STRATEGIES = Set.of("structured", "fixed");

    private CourseValidator() {
    }

    /** Сводка валидации одного JSONL. */
    public record Summary(
            Path file,
            int chunks,
            int validRecords,
            int uniqueIds,
            int files,
            int corpusFiles,
            Map<String, Integer> strategies,
            Map<String, Integer> sources,
            int synthetic,
            int exact,
            long charsTotal,
            double charsMean,
            int charsMin,
            int charsMax,
            List<String> errors) {

        public Map<String, Object> toMap() {
            Map<String, Object> summary = new LinkedHashMap<>();
            summary.put("file", file.toString());
            summary.put("chunks", chunks);
            summary.put("valid_records", validRecords);
            summary.put("unique_ids", uniqueIds);
            summary.put("files", files);
            summary.put("corpus_files", corpusFiles);
            summary.put("strategies", strategies);
            summary.put("sources", sources);
            summary.put("synthetic", synthetic);
            summary.put("exact", exact);
            Map<String, Object> chars = new LinkedHashMap<>();
            chars.put("total", charsTotal);
            chars.put("mean", charsMean);
            chars.put("min", charsMin);
            chars.put("max", charsMax);
            summary.put("chars_utf16", chars);
            summary.put("errors", errors);
            return summary;
        }
    }

    public static Summary validate(Path chunksPath, CorpusModel corpus, List<String> excludes,
                                   Path sameFiles) throws IOException {
        List<AnalysisIo.RawLine> lines = AnalysisIo.readLines(chunksPath);
        List<JsonNode> records = new ArrayList<>();
        List<String> errors = new ArrayList<>();
        for (AnalysisIo.RawLine line : lines) {
            if (line.text().isBlank()) {
                errors.add("line " + line.number() + ": empty JSONL line");
                continue;
            }
            try {
                JsonNode node = FixedChunker.MAPPER.readTree(line.text());
                records.add(node);
            } catch (IOException e) {
                errors.add("line " + line.number() + ": invalid JSON: " + e.getMessage());
            }
        }
        if (records.isEmpty() && errors.isEmpty()) {
            errors.add(chunksPath + ": the chunk file is empty");
        }
        Set<String> seenIds = new LinkedHashSet<>();
        Set<String> seenPaths = new TreeSet<>();
        Map<String, Integer> strategies = new TreeMap<>();
        Map<String, Integer> sources = new TreeMap<>();
        List<Integer> chars = new ArrayList<>();
        int synthetic = 0;
        int exact = 0;
        int validRecords = 0;

        for (int index = 0; index < records.size(); index++) {
            JsonNode record = records.get(index);
            int lineNo = index + 1;
            List<String> problems = new ArrayList<>();
            Map<String, Object> stats = validateRecord(record, lineNo, corpus, excludes, problems);
            errors.addAll(problems);
            if (stats == null) {
                continue;
            }
            validRecords++;
            String identifier = (String) stats.get("id");
            if (!seenIds.add(identifier)) {
                errors.add("line " + lineNo + ": duplicate chunk id '" + identifier + "'");
            }
            String path = (String) stats.get("path");
            seenPaths.add(path);
            strategies.merge((String) stats.get("strategy"), 1, Integer::sum);
            sources.merge((String) stats.get("source"), 1, Integer::sum);
            if (Boolean.TRUE.equals(stats.get("synthetic"))) {
                synthetic++;
            } else {
                exact++;
            }
            chars.add((Integer) stats.get("chars"));
        }

        Set<String> missing = new TreeSet<>(corpus.sortedDeclaredPaths());
        missing.removeAll(seenPaths);
        if (!missing.isEmpty()) {
            errors.add("corpus documents without chunks: " + String.join(", ", missing));
        }
        Set<String> unknown = new TreeSet<>(seenPaths);
        unknown.removeAll(corpus.sortedDeclaredPaths());
        if (!unknown.isEmpty()) {
            errors.add("chunk paths outside the corpus manifest: " + String.join(", ", unknown));
        }

        if (sameFiles != null) {
            List<AnalysisIo.RawLine> otherLines = AnalysisIo.readLines(sameFiles);
            Set<String> otherPaths = new TreeSet<>();
            for (AnalysisIo.RawLine line : otherLines) {
                if (line.text().isBlank()) {
                    continue;
                }
                try {
                    JsonNode node = FixedChunker.MAPPER.readTree(line.text());
                    if (node != null && node.path("path").isTextual()) {
                        otherPaths.add(node.get("path").asText());
                    }
                } catch (IOException e) {
                    errors.add(sameFiles.getFileName() + ": line " + line.number()
                            + ": invalid JSON: " + e.getMessage());
                }
            }
            Set<String> onlyHere = new TreeSet<>(seenPaths);
            onlyHere.removeAll(otherPaths);
            Set<String> onlyThere = new TreeSet<>(otherPaths);
            onlyThere.removeAll(seenPaths);
            if (!onlyHere.isEmpty()) {
                errors.add("files only in " + chunksPath.getFileName() + ": " + String.join(", ", onlyHere));
            }
            if (!onlyThere.isEmpty()) {
                errors.add("files only in " + sameFiles.getFileName() + ": " + String.join(", ", onlyThere));
            }
        }

        long total = chars.stream().mapToLong(Integer::longValue).sum();
        int min = chars.stream().mapToInt(Integer::intValue).min().orElse(0);
        int max = chars.stream().mapToInt(Integer::intValue).max().orElse(0);
        double mean = chars.isEmpty() ? 0.0 : Metrics.round((double) total / chars.size(), 1);
        return new Summary(chunksPath, records.size(), validRecords, seenIds.size(),
                seenPaths.size(), corpus.documents().size(), strategies, sources,
                synthetic, exact, total, mean, min, max, List.copyOf(errors));
    }

    private static Map<String, Object> validateRecord(
            JsonNode record, int lineNo, CorpusModel corpus, List<String> excludes,
            List<String> problems) {
        String prefix = "line " + lineNo + ": ";
        if (record == null || !record.isObject()) {
            problems.add(prefix + "JSONL record must be an object");
            return null;
        }
        List<String> missing = new ArrayList<>();
        for (String field : REQUIRED_FIELDS) {
            if (!record.has(field) || record.get(field).isNull()) {
                missing.add(field);
            }
        }
        if (!missing.isEmpty()) {
            problems.add(prefix + "missing required field(s): " + String.join(", ", missing));
            return null;
        }
        for (String field : STRING_FIELDS) {
            JsonNode value = record.get(field);
            if (!value.isTextual() || value.asText().isBlank()) {
                problems.add(field + " must be a non-empty string");
            }
        }
        for (String field : NULLABLE_STRING_FIELDS) {
            JsonNode value = record.get(field);
            if (value != null && !value.isNull() && !value.isTextual()) {
                problems.add(field + " must be a string or null");
            }
        }
        int startLine = record.get("startLine").isIntegralNumber()
                ? record.get("startLine").asInt() : Integer.MIN_VALUE;
        int endLine = record.get("endLine").isIntegralNumber()
                ? record.get("endLine").asInt() : Integer.MIN_VALUE;
        if (startLine == Integer.MIN_VALUE || startLine < 1) {
            problems.add("startLine must be a positive integer, got " + record.get("startLine"));
        }
        if (endLine == Integer.MIN_VALUE || endLine < startLine) {
            problems.add("endLine must be an integer >= startLine, got " + record.get("endLine"));
        }
        if (record.get("lines").isTextual()) {
            String expected = record.get("startLine").asText() + "-" + record.get("endLine").asText();
            String lines = record.get("lines").asText();
            if (!expected.equals(lines)) {
                problems.add("lines='" + lines + "' does not match startLine/endLine '" + expected + "'");
            } else if (!lines.matches("^\\d+-\\d+$")) {
                problems.add("lines='" + lines + "' is not in '<start>-<end>' form");
            }
        } else {
            problems.add("lines must be a string");
        }
        if (!RECORD_TYPES.contains(record.get("type").asText())) {
            problems.add("type must be one of " + RECORD_TYPES + ", got " + record.get("type"));
        }
        if (!STRATEGIES.contains(record.get("strategy").asText())) {
            problems.add("strategy must be one of " + STRATEGIES + ", got " + record.get("strategy"));
        }
        if (!CorpusModel.SOURCE_TYPES.contains(record.get("source").asText())) {
            problems.add("source must be one of " + CorpusModel.SOURCE_TYPES
                    + ", got " + record.get("source"));
        }
        if (!record.get("synthetic").isBoolean()) {
            problems.add("synthetic must be a boolean");
        }
        String identifier = record.get("id").asText();
        if (!identifier.matches("^[0-9a-f]{16}$")) {
            problems.add("id '" + identifier + "' must be 16 lowercase hex characters");
        }
        if (!identifier.equals(record.get("chunk_id").asText())) {
            problems.add("chunk_id '" + record.get("chunk_id").asText()
                    + "' must equal id '" + identifier + "'");
        }
        if (!record.get("path").asText().equals(record.get("file").asText())) {
            problems.add("file '" + record.get("file").asText()
                    + "' must equal path '" + record.get("path").asText() + "'");
        }

        String text = record.get("text").asText();
        if (text.isEmpty()) {
            problems.add("text must be a non-empty string");
            return null;
        }
        if (text.indexOf('\r') >= 0) {
            problems.add("text contains CR; the corpus must be LF-normalized");
        }
        if (CodePoints.hasLoneSurrogate(text)) {
            problems.add("text contains a lone UTF-16 surrogate code point");
        }
        for (String field : List.of("text", "title", "section")) {
            JsonNode value = record.get(field);
            if (value != null && value.isTextual()) {
                List<String> found = SecretScanner.scan(value.asText());
                if (!found.isEmpty()) {
                    problems.add(field + " contains a forbidden signature: " + String.join(", ", found));
                }
            }
        }

        int chars = record.get("chars").isIntegralNumber() ? record.get("chars").asInt() : 0;
        if (chars <= 0) {
            problems.add("chars must be a positive integer, got " + record.get("chars"));
        } else if (chars != text.length()) {
            problems.add("chars=" + chars + " does not equal the UTF-16 code-unit length "
                    + text.length() + " for chunk " + identifier);
        }

        problems.addAll(validatePath(record, corpus, excludes));

        CorpusModel.Document document = corpus.document(record.get("path").asText());
        if (document == null) {
            return null;
        }
        String source = document.text();
        int sourceLines = (int) source.chars().filter(ch -> ch == '\n').count() + 1;
        if (endLine != Integer.MIN_VALUE && endLine > sourceLines) {
            problems.add("endLine=" + endLine + " is outside the document (" + sourceLines + " lines)");
        }

        if (record.get("synthetic").asBoolean(false)) {
            if (record.has("startChar") && !record.get("startChar").isNull()
                    || record.has("endChar") && !record.get("endChar").isNull()) {
                problems.add("synthetic chunk must not carry startChar/endChar offsets");
            }
            JsonNode reason = record.get("synthetic_reason");
            if (reason == null || !reason.isTextual() || reason.asText().isBlank()) {
                problems.add("synthetic chunk must declare a non-empty synthetic_reason");
            }
            if (record.path("exact_slice").asBoolean(false)) {
                problems.add("synthetic chunk must not claim exact_slice=true");
            }
        } else {
            JsonNode startNode = record.get("startChar");
            JsonNode endNode = record.get("endChar");
            if (startNode == null || !startNode.isIntegralNumber()
                    || endNode == null || !endNode.isIntegralNumber()) {
                problems.add("non-synthetic chunk must carry integer startChar/endChar offsets");
            } else {
                int start = startNode.asInt();
                int end = endNode.asInt();
                int sourceLength = CodePoints.length(source);
                if (!(0 <= start && start < end && end <= sourceLength)) {
                    problems.add("offsets " + start + "-" + end
                            + " are outside the document (len=" + sourceLength + ")");
                } else {
                    if (!CodePoints.substring(source, start, end).equals(text)) {
                        problems.add("text does not equal source[" + start + ":" + end + "] of '"
                                + record.get("path").asText() + "'");
                    }
                    int[] derived = CodePoints.lineRange(source, start, end);
                    if (derived[0] != startLine || derived[1] != endLine) {
                        problems.add("offsets " + start + "-" + end + " point at lines "
                                + derived[0] + "-" + derived[1] + ", but startLine/endLine say "
                                + record.get("lines").asText());
                    }
                }
            }
            if (record.path("exact_slice").isBoolean() && !record.get("exact_slice").asBoolean()) {
                problems.add("non-synthetic chunk must not claim exact_slice=false");
            }
        }

        Map<String, Object> stats = new LinkedHashMap<>();
        stats.put("id", identifier);
        stats.put("path", record.get("path").asText());
        stats.put("source", record.get("source").asText());
        stats.put("strategy", record.get("strategy").asText());
        stats.put("synthetic", record.get("synthetic").asBoolean(false));
        stats.put("chars", chars);
        return stats;
    }

    private static List<String> validatePath(JsonNode record, CorpusModel corpus, List<String> excludes) {
        List<String> problems = new ArrayList<>();
        String path = record.get("path").asText();
        if (path.contains("\\")) {
            problems.add("path '" + path + "' uses backslashes");
        }
        if (path.startsWith("/")) {
            problems.add("path '" + path + "' is absolute");
        }
        List<String> parts = List.of(path.split("/", -1));
        boolean bad = parts.stream().anyMatch(part -> part.isEmpty() || part.equals(".") || part.equals(".."));
        if (bad) {
            problems.add("path '" + path + "' contains an empty, '.' or '..' segment");
        }
        if (parts.contains(".") || parts.contains(".git") || parts.contains("raw")) {
            problems.add("path '" + path + "' points at raw/.git content");
        }
        String matched = GlobPattern.matchesAny(path, excludes);
        if (matched != null) {
            problems.add("path '" + path + "' matches the excluded pattern '" + matched + "'");
        }
        if (!corpus.declaredPaths().contains(path)) {
            problems.add("path '" + path + "' is not a document of the corpus manifest");
            return problems;
        }
        CorpusModel.Document document = corpus.document(path);
        if (document == null) {
            problems.add("path '" + path + "' is declared but its file cannot be read");
            return problems;
        }
        if (!record.get("source").asText().equals(document.sourceType())) {
            problems.add("source '" + record.get("source").asText()
                    + "' does not match the manifest source_type '" + document.sourceType()
                    + "' for '" + path + "'");
        }
        if (record.has("unit") && record.get("unit").isTextual()
                && corpus.unitName() != null
                && !record.get("unit").asText().equals(corpus.unitName())) {
            problems.add("unit '" + record.get("unit").asText()
                    + "' is not the corpus unit '" + corpus.unitName() + "'");
        }
        return problems;
    }

    public static List<String> loadExcludes(Path configPath, boolean explicit) {
        List<String> patterns = new ArrayList<>(DEFAULT_EXCLUDES);
        if (!Files.isRegularFile(configPath)) {
            if (explicit) {
                throw AnalysisException.config("config is missing: " + configPath);
            }
            return List.copyOf(patterns);
        }
        JsonNode config;
        try {
            config = FixedChunker.MAPPER.readTree(CodePoints.readUtf8(configPath));
        } catch (IOException e) {
            throw AnalysisException.config("cannot read config " + configPath + ": " + e.getMessage(), e);
        }
        JsonNode extra = config == null ? null : config.get("exclude_patterns");
        if (extra != null && extra.isArray()) {
            for (JsonNode item : extra) {
                if (item.isTextual() && !item.asText().isBlank()) {
                    patterns.add(item.asText());
                }
            }
        }
        return List.copyOf(patterns);
    }
}
