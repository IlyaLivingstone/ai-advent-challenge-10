package com.ilyalivingstone.aiadvent.day21.analysis;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeSet;

/** Выравнивание chunk-записей на точные срезы документов корпуса. */
public final class ChunkAligner {

    /** Диагностика выравнивания одной стратегии. */
    public record Alignment(
            int synthetic,
            int aligned,
            int uniqueIds,
            List<String> duplicateIds,
            Map<String, Integer> charsField,
            List<Map<String, Object>> unresolved,
            List<Map<String, Object>> ambiguous,
            List<Map<String, Object>> unaligned,
            List<String> offsetInclusive) {
    }

    private ChunkAligner() {
    }

    public static Alignment align(List<ChunkRecord> chunks, CorpusModel corpus) {
        int synthetic = 0;
        int aligned = 0;
        Map<String, Integer> charsField = new LinkedHashMap<>();
        charsField.put("utf16", 0);
        charsField.put("code_points", 0);
        charsField.put("mismatch", 0);
        charsField.put("absent", 0);
        List<Map<String, Object>> unresolved = new ArrayList<>();
        List<Map<String, Object>> ambiguous = new ArrayList<>();
        List<Map<String, Object>> unaligned = new ArrayList<>();
        List<String> offsetInclusive = new ArrayList<>();

        for (ChunkRecord chunk : chunks) {
            Integer declared = chunk.declaredChars;
            if (declared == null) {
                charsField.merge("absent", 1, Integer::sum);
            } else if (declared == chunk.charsUtf16) {
                charsField.merge("utf16", 1, Integer::sum);
            } else if (declared == chunk.charsCodePoints) {
                charsField.merge("code_points", 1, Integer::sum);
            } else {
                charsField.merge("mismatch", 1, Integer::sum);
            }
            if (chunk.synthetic) {
                chunk.alignment = "synthetic";
                synthetic++;
                continue;
            }
            CorpusModel.Resolution resolution = corpus.resolve(List.of(
                    chunk.path == null ? "" : chunk.path,
                    chunk.file == null ? "" : chunk.file));
            if (resolution.document() == null) {
                chunk.resolutionNote = resolution.method();
                if ("ambiguous".equals(resolution.method())) {
                    Map<String, Object> item = new LinkedHashMap<>();
                    item.put("chunk_id", chunk.chunkId);
                    item.put("path", chunk.path != null ? chunk.path : chunk.file);
                    item.put("matches", resolution.matches().stream()
                            .map(CorpusModel.Document::manifestPath).toList());
                    ambiguous.add(item);
                } else {
                    Map<String, Object> item = new LinkedHashMap<>();
                    item.put("chunk_id", chunk.chunkId);
                    item.put("path", chunk.path != null ? chunk.path : chunk.file);
                    unresolved.add(item);
                }
                continue;
            }
            chunk.doc = resolution.document();
            Interval interval = matchInterval(chunk, resolution.document());
            if (interval == null) {
                chunk.alignment = "unaligned";
                Map<String, Object> item = new LinkedHashMap<>();
                item.put("chunk_id", chunk.chunkId);
                item.put("path", chunk.doc.manifestPath());
                item.put("note", chunk.resolutionNote);
                unaligned.add(item);
                continue;
            }
            chunk.startOffset = interval.start();
            chunk.endOffset = interval.end();
            chunk.alignment = interval.method();
            aligned++;
            if ("startChar-inclusive".equals(interval.method())) {
                offsetInclusive.add(chunk.chunkId);
            }
        }

        Map<String, Integer> counts = new LinkedHashMap<>();
        for (ChunkRecord chunk : chunks) {
            counts.merge(chunk.chunkId, 1, Integer::sum);
        }
        Set<String> duplicates = new TreeSet<>();
        for (Map.Entry<String, Integer> entry : counts.entrySet()) {
            if (entry.getValue() > 1) {
                duplicates.add(entry.getKey());
            }
        }
        return new Alignment(synthetic, aligned, counts.size(), List.copyOf(duplicates),
                charsField, List.copyOf(unresolved), List.copyOf(ambiguous),
                List.copyOf(unaligned), List.copyOf(offsetInclusive));
    }

    private record Interval(int start, int end, String method) {
    }

    private static Interval matchInterval(ChunkRecord chunk, CorpusModel.Document document) {
        String text = document.text();
        int cpLength = CodePoints.length(text);
        if (chunk.startChar != null && chunk.endChar != null) {
            for (boolean inclusive : new boolean[]{false, true}) {
                int end = chunk.endChar + (inclusive ? 1 : 0);
                if (chunk.startChar >= 0 && chunk.startChar <= end && end <= cpLength
                        && CodePoints.substring(text, chunk.startChar, end).equals(chunk.text)) {
                    return new Interval(chunk.startChar, end,
                            inclusive ? "startChar-inclusive" : "startChar");
                }
            }
            chunk.resolutionNote = "startChar does not match text";
        }
        if (chunk.startLine != null && chunk.endLine != null) {
            int[] span = lineSpan(text, chunk.startLine, chunk.endLine);
            if (span != null) {
                int start = span[0];
                int end = span[1];
                String region = text.substring(start, end);
                if (region.equals(chunk.text)) {
                    return new Interval(CodePoints.utf16IndexToCodePoint(text, start),
                            CodePoints.utf16IndexToCodePoint(text, end), "startLine");
                }
                if (CodePoints.stripTrailingNewlines(region).equals(chunk.text)) {
                    int noNewlineEnd = start + chunk.text.length();
                    return new Interval(CodePoints.utf16IndexToCodePoint(text, start),
                            CodePoints.utf16IndexToCodePoint(text, noNewlineEnd),
                            "startLine-no-newline");
                }
            }
            chunk.resolutionNote = "line range does not match text";
        }
        if (!chunk.text.isEmpty()) {
            int first = text.indexOf(chunk.text);
            if (first != -1 && text.indexOf(chunk.text, first + 1) == -1) {
                int end = first + chunk.text.length();
                return new Interval(CodePoints.utf16IndexToCodePoint(text, first),
                        CodePoints.utf16IndexToCodePoint(text, end), "unique-search");
            }
        }
        if (chunk.resolutionNote == null) {
            chunk.resolutionNote = "no exact source slice";
        }
        return null;
    }

    private static int[] lineSpan(String text, int startLine, int endLine) {
        if (startLine < 1) {
            return null;
        }
        List<Integer> starts = com.ilyalivingstone.aiadvent.day21.io.TextLines.lineStarts(text);
        if (startLine > starts.size()) {
            return null;
        }
        int start = starts.get(startLine - 1);
        if (endLine < startLine) {
            return null;
        }
        int end = endLine < starts.size() ? starts.get(endLine) : text.length();
        if (end < start) {
            return null;
        }
        return new int[]{start, end};
    }
}
