package com.ilyalivingstone.aiadvent.day21.analysis;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.ilyalivingstone.aiadvent.day21.io.TextLines;

import java.io.IOException;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import java.util.TreeSet;

/**
 * Добавляет метаданные Day 21 к JSONL нарезки (S1 и S2).
 *
 * <p>Для structured-чанков (S1) источником истины служит диапазон строк; для
 * fixed-чанков (S2) — уже доказанные code-point offsets. Текст, не являющийся
 * точным срезом, допустим только у известных synthetic-сводок. Все исходные
 * поля записи сохраняются.</p>
 */
public final class MetadataEnricher {

    public static final Set<String> SUMMARY_KINDS = Set.of(
            "class", "interface", "enum", "record", "process");
    public static final Set<String> SUMMARY_NOTES = Set.of("process-summary");

    private MetadataEnricher() {
    }

    /** Результат enrichment-прогона. */
    public record Result(int chunks, int exact, int synthetic, int files, long chars,
                         Map<String, Integer> bySource, Map<String, Integer> syntheticKinds) {
    }

    public static Result enrichFile(Path input, Path output, String strategy, CorpusModel corpus)
            throws IOException {
        if (!"structured".equals(strategy) && !"fixed".equals(strategy)) {
            throw AnalysisException.config("unsupported strategy " + strategy);
        }
        List<AnalysisIo.RawLine> lines = AnalysisIo.readLines(input);
        if (lines.isEmpty() || lines.stream().allMatch(line -> line.text().isBlank())) {
            throw AnalysisException.data("input JSONL " + input + " is empty");
        }
        List<ObjectNode> enriched = new ArrayList<>();
        Set<String> seenIds = new HashSet<>();
        for (AnalysisIo.RawLine line : lines) {
            if (line.text().isBlank()) {
                throw AnalysisException.data("line " + line.number() + ": empty JSONL line");
            }
            JsonNode node;
            try {
                node = FixedChunker.MAPPER.readTree(line.text());
            } catch (IOException e) {
                throw AnalysisException.data("line " + line.number() + ": invalid JSON: " + e.getMessage(), e);
            }
            if (node == null || !node.isObject()) {
                throw AnalysisException.data("line " + line.number() + ": JSONL record must be an object");
            }
            ObjectNode record = enrich((ObjectNode) node, strategy, corpus, line.number());
            String id = record.get("id").asText();
            if (!seenIds.add(id)) {
                throw AnalysisException.data("line " + line.number() + ": duplicate chunk id " + id);
            }
            enriched.add(record);
        }
        Set<String> paths = new TreeSet<>();
        for (ObjectNode record : enriched) {
            paths.add(record.get("path").asText());
        }
        List<String> missing = new ArrayList<>();
        for (String declared : corpus.sortedDeclaredPaths()) {
            if (!paths.contains(declared)) {
                missing.add(declared);
            }
        }
        if (!missing.isEmpty()) {
            throw AnalysisException.data("manifest documents without any chunk: " + String.join(", ", missing));
        }

        StringBuilder content = new StringBuilder();
        for (ObjectNode record : enriched) {
            content.append(AnalysisIo.compact(record)).append('\n');
        }
        AnalysisIo.writeAtomic(output, content.toString());

        int synthetic = 0;
        long chars = 0;
        Map<String, Integer> bySource = new TreeMap<>();
        Map<String, Integer> syntheticKinds = new TreeMap<>();
        for (ObjectNode record : enriched) {
            boolean isSynthetic = record.path("synthetic").asBoolean(false);
            if (isSynthetic) {
                synthetic++;
                String kind = record.path("symbolKind").asText("unknown");
                syntheticKinds.merge(kind.isBlank() ? "unknown" : kind, 1, Integer::sum);
            }
            chars += record.path("chars").asLong();
            bySource.merge(record.path("source").asText("unknown"), 1, Integer::sum);
        }
        return new Result(enriched.size(), enriched.size() - synthetic, synthetic,
                paths.size(), chars, bySource, syntheticKinds);
    }

    public static ObjectNode enrich(ObjectNode record, String strategy, CorpusModel corpus, int lineNo) {
        String prefix = "line " + lineNo + ": ";
        for (String key : List.of("id", "path", "text")) {
            if (!record.has(key) || record.get(key).isNull()) {
                throw AnalysisException.data(prefix + "missing required field '" + key + "'");
            }
        }
        String identifier = record.get("id").asText();
        if (!identifier.matches("^[0-9a-f]{16}$")) {
            throw AnalysisException.data(prefix + "id must be 16 lowercase hex characters");
        }
        String path = record.get("path").asText();
        if (path.isBlank()) {
            throw AnalysisException.data(prefix + "path must be a non-empty string");
        }
        if (corpus.prefix() != null && path.startsWith(corpus.prefix())) {
            throw AnalysisException.data(prefix + "path '" + path
                    + "' must be unit-relative; drop the '" + corpus.prefix() + "' prefix");
        }
        if (path.startsWith("/") || path.contains("\\")) {
            throw AnalysisException.data(prefix + "path '" + path
                    + "' must be a relative POSIX path inside the corpus unit");
        }
        for (String segment : path.split("/", -1)) {
            if (segment.isEmpty() || segment.equals(".") || segment.equals("..")) {
                throw AnalysisException.data(prefix + "path '" + path
                        + "' must be a relative POSIX path inside the corpus unit");
            }
        }
        String text = record.get("text").asText();
        if (text.isEmpty()) {
            throw AnalysisException.data(prefix + "text must be a non-empty string");
        }
        if (text.indexOf('\r') >= 0) {
            throw AnalysisException.data(prefix + "text contains CR; the corpus must be LF-normalized");
        }
        CorpusModel.Document document = corpus.document(path);
        if (document == null) {
            throw AnalysisException.data(prefix + "chunk path '" + path
                    + "' is not a document of the corpus manifest");
        }
        String source = document.text();
        int startLine = requireInt(record, "startLine", lineNo);
        int endLine = requireInt(record, "endLine", lineNo);
        if (startLine < 1 || endLine < startLine) {
            throw AnalysisException.data(prefix + "bad line range " + startLine + "-" + endLine);
        }
        String expectedLines = startLine + "-" + endLine;
        if (record.has("lines") && !record.get("lines").isNull()) {
            String linesValue = record.get("lines").asText();
            if (!expectedLines.equals(linesValue)) {
                throw AnalysisException.data(prefix + "lines='" + linesValue
                        + "' does not match startLine/endLine '" + expectedLines + "'");
            }
        }
        SliceBounds bounds = sliceBounds(record, source, startLine, endLine, prefix);
        boolean exact = text.equals(bounds.text());
        JsonNode noteNode = record.get("note");
        String note = noteNode != null && noteNode.isTextual() ? noteNode.asText() : null;
        String kind = record.path("symbolKind").asText(null);
        boolean synthetic;
        String reason;
        if ("structured".equals(strategy)) {
            if (exact) {
                synthetic = false;
                reason = null;
            } else if ((kind != null && SUMMARY_KINDS.contains(kind))
                    || (note != null && SUMMARY_NOTES.contains(note))) {
                synthetic = true;
                reason = note != null && !note.isBlank() ? note : kind + "-summary";
            } else {
                throw AnalysisException.data(prefix + "chunk " + identifier + " ("
                        + (kind == null ? "unknown" : kind) + ") text is not an exact slice of "
                        + path + ":" + expectedLines + " and is not a known synthetic summary");
            }
        } else {
            if (exact) {
                synthetic = false;
                reason = null;
            } else if (record.path("synthetic").asBoolean(false)
                    && record.path("synthetic_reason").isTextual()) {
                synthetic = true;
                reason = record.get("synthetic_reason").asText();
            } else {
                throw AnalysisException.data(prefix + "fixed chunk " + identifier
                        + " text is not an exact slice of " + path + ":" + expectedLines
                        + " and has no synthetic marker");
            }
        }

        int computedChars = text.length();
        if (record.has("chars") && !record.get("chars").isNull()) {
            if (!record.get("chars").isIntegralNumber() || record.get("chars").asInt() != computedChars) {
                throw AnalysisException.data(prefix + "chars=" + record.get("chars")
                        + " does not match UTF-16 code units " + computedChars
                        + " for chunk " + identifier);
            }
        }
        String title = record.path("title").asText("");
        if (title.isBlank()) {
            title = document.title();
        }
        checkExisting(record, "strategy", strategy, prefix);
        checkExisting(record, "source", document.sourceType(), prefix);
        checkExisting(record, "file", path, prefix);
        checkExisting(record, "chunk_id", identifier, prefix);

        ObjectNode out = record.deepCopy();
        out.put("source", document.sourceType());
        out.put("file", path);
        out.put("title", title);
        out.put("section", deriveSection(out, title));
        out.put("chunk_id", identifier);
        out.put("strategy", strategy);
        out.put("synthetic", synthetic);
        out.put("exact_slice", exact);
        out.put("chars", computedChars);
        out.put("lines", expectedLines);
        out.put("startLine", startLine);
        out.put("endLine", endLine);
        if (exact) {
            checkExistingInt(record, "startChar", bounds.start(), prefix);
            checkExistingInt(record, "endChar", bounds.end(), prefix);
            out.put("startChar", bounds.start());
            out.put("endChar", bounds.end());
            out.remove("synthetic_reason");
        } else {
            out.remove(List.of("startChar", "endChar"));
            out.put("synthetic", true);
            out.put("synthetic_reason", reason);
        }
        return out;
    }

    private record SliceBounds(int start, int end, String text) {
    }

    private static SliceBounds sliceBounds(ObjectNode record, String source,
                                           int startLine, int endLine, String prefix) {
        JsonNode startNode = record.get("startChar");
        JsonNode endNode = record.get("endChar");
        boolean startMissing = startNode == null || startNode.isNull();
        boolean endMissing = endNode == null || endNode.isNull();
        if (startMissing && endMissing) {
            TextLines.Slice slice = TextLines.sliceByLines(source, startLine, endLine);
            int start = CodePoints.utf16IndexToCodePoint(source, slice.startUtf16());
            int end = CodePoints.utf16IndexToCodePoint(source, slice.endUtf16());
            return new SliceBounds(start, end, slice.text());
        }
        if (startMissing || endMissing || !startNode.isIntegralNumber() || !endNode.isIntegralNumber()) {
            throw AnalysisException.data(prefix + "startChar/endChar are inconsistent with the source");
        }
        int start = startNode.asInt();
        int end = endNode.asInt();
        int sourceLength = CodePoints.length(source);
        if (!(0 <= start && start < end && end <= sourceLength)) {
            throw AnalysisException.data(prefix + "startChar/endChar are inconsistent with the source ("
                    + start + ", " + end + ")");
        }
        int[] derived = CodePoints.lineRange(source, start, end);
        if (derived[0] != startLine || derived[1] != endLine) {
            throw AnalysisException.data(prefix + "offsets " + start + "-" + end
                    + " point at lines " + derived[0] + "-" + derived[1]
                    + ", but startLine/endLine say " + startLine + "-" + endLine);
        }
        return new SliceBounds(start, end, CodePoints.substring(source, start, end));
    }

    private static String deriveSection(ObjectNode record, String title) {
        String kind = record.path("symbolKind").asText("");
        String type = record.path("type").asText("");
        List<String> candidates = kind.equals("doc-section") || type.equals("doc")
                ? List.of("title", "symbol")
                : List.of("fqn", "symbol", "title");
        for (String key : candidates) {
            String value = record.path(key).asText("");
            if (!value.isBlank()) {
                return value.strip();
            }
        }
        throw AnalysisException.data("cannot derive a non-empty 'section' for chunk "
                + record.path("id").asText() + " (title '" + title + "')");
    }

    private static int requireInt(ObjectNode record, String key, int lineNo) {
        JsonNode value = record.get(key);
        if (value == null || !value.isIntegralNumber() || !value.canConvertToInt()) {
            throw AnalysisException.data("line " + lineNo + ": field '" + key + "' must be an integer");
        }
        return value.asInt();
    }

    private static void checkExisting(ObjectNode record, String key, String expected, String prefix) {
        JsonNode value = record.get(key);
        if (value != null && !value.isNull() && !expected.equals(value.asText())) {
            throw AnalysisException.data(prefix + "field '" + key + "' is '" + value.asText()
                    + "', expected '" + expected + "'");
        }
    }

    private static void checkExistingInt(ObjectNode record, String key, int expected, String prefix) {
        JsonNode value = record.get(key);
        if (value != null && !value.isNull() && (!value.isIntegralNumber() || value.asInt() != expected)) {
            throw AnalysisException.data(prefix + "field '" + key + "' is " + value
                    + ", expected " + expected);
        }
    }

    /** Сводная статистика для CLI. */
    public static Map<String, Object> summary(Result result, String strategy) {
        Map<String, Object> summary = new LinkedHashMap<>();
        summary.put("strategy", strategy);
        summary.put("chunks", result.chunks());
        summary.put("exact", result.exact());
        summary.put("synthetic", result.synthetic());
        summary.put("files", result.files());
        summary.put("chars", result.chars());
        return summary;
    }
}
