package com.ilyalivingstone.aiadvent.day21.analysis;

import com.fasterxml.jackson.databind.JsonNode;
import com.ilyalivingstone.aiadvent.day21.io.Sha256;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import java.util.TreeSet;

/**
 * Детерминированное сравнение S1 (structure-aware) и S2 (fixed-size).
 *
 * <p>Портирует текущую Python-семантику отчёта: размеры в code points и UTF-16,
 * P95 nearest-rank, гистограмма, покрытие/перекрытие/точные дубликаты, разрывы
 * предложений/Java-методов/Markdown-таблиц/списков с дедупликацией overlap,
 * text/effective context-loss, опциональная диагностика индексов и cosine по
 * {@code vectors.jsonl}. Приватный текст в отчёт не попадает: только агрегаты,
 * audit-строки и локальные git-ignored examples.</p>
 */
public final class CompareEngine {

    public static final String TOOL = "java:analysis.CompareCommand";
    public static final String TOOL_VERSION = "1.0";
    public static final int SCHEMA_VERSION = 1;
    public static final List<Integer> DEFAULT_HISTOGRAM_EDGES = List.of(
            0, 200, 400, 600, 800, 1000, 1200, 1600, 2000, 3000, 5000, 8000);
    public static final double DEFAULT_SEMANTIC_THRESHOLD = 0.55;
    public static final List<String> BOUNDARY_KINDS = List.of(
            "sentence", "java_method", "markdown_table", "markdown_list");

    private CompareEngine() {
    }

    /** Результат анализа одной стратегии: внутренние данные + warnings/strict. */
    public record StrategyResult(
            String name,
            Map<String, Object> data,
            List<String> warnings,
            List<String> strictIssues) {

        public Map<String, Object> publicData() {
            return publicStrategy(data);
        }
    }

    /** Отчёт + обе внутренние стратегии (для локальных examples). */
    public record ReportResult(
            Map<String, Object> report,
            StrategyResult s1,
            StrategyResult s2) {
    }

    public static ReportResult compare(
            Path s1Path,
            Path s2Path,
            Path corpusDir,
            Path indexS1,
            Path indexS2,
            List<Integer> histogramEdges,
            double semanticThreshold,
            boolean strict) {
        CorpusModel corpus = CorpusModel.load(corpusDir);
        StrategyResult s1 = analyzeStrategy("s1", s1Path, corpus, indexS1,
                histogramEdges, semanticThreshold, strict);
        StrategyResult s2 = analyzeStrategy("s2", s2Path, corpus, indexS2,
                histogramEdges, semanticThreshold, strict);
        Map<String, Object> report = buildReport(s1, s2, corpus, corpusDir,
                indexS1, indexS2, histogramEdges, semanticThreshold);
        return new ReportResult(report, s1, s2);
    }

    public static StrategyResult analyzeStrategy(
            String name,
            Path chunksPath,
            CorpusModel corpus,
            Path indexDir,
            List<Integer> histogramEdges,
            double semanticThreshold,
            boolean strict) {
        List<String> warnings = new ArrayList<>();
        List<ChunkRecord> chunks = ChunkLoader.load(chunksPath, warnings);
        ChunkAligner.Alignment alignment = ChunkAligner.align(chunks, corpus);

        List<Integer> sizesCodePoints = new ArrayList<>();
        List<Integer> sizesUtf16 = new ArrayList<>();
        List<Integer> words = new ArrayList<>();
        for (ChunkRecord chunk : chunks) {
            sizesCodePoints.add(chunk.charsCodePoints);
            sizesUtf16.add(chunk.charsUtf16);
            words.add(CodePoints.wordCount(chunk.text));
        }

        Map<String, Object> coverage = coverageMetrics(chunks, corpus);
        Map<String, Object> duplication = duplicationMetrics(chunks);
        Map<String, Object> boundaries = boundaryMetrics(chunks, corpus);
        Map<String, Object> contextLoss = contextLossMetrics(chunks);
        Map<String, Object> indexPayload = loadStrategyIndex(indexDir, chunksPath, chunks, warnings);
        @SuppressWarnings("unchecked")
        Map<String, List<Double>> vectors = (Map<String, List<Double>>)
                indexPayload.getOrDefault("_vectors", Map.of());
        Map<String, Object> semantic = semanticContextLoss(chunks, vectors, semanticThreshold);

        Map<String, Object> sizes = new LinkedHashMap<>();
        sizes.put("code_points", Metrics.summarizeInt(sizesCodePoints));
        sizes.put("utf16", Metrics.summarizeInt(sizesUtf16));
        sizes.put("words", Metrics.summarizeInt(words));

        Map<String, Object> counts = new LinkedHashMap<>();
        counts.put("records", chunks.size());
        counts.put("unique_ids", alignment.uniqueIds());
        counts.put("duplicate_ids", alignment.duplicateIds());
        counts.put("synthetic", alignment.synthetic());
        counts.put("aligned", alignment.aligned());
        counts.put("unaligned", alignment.unaligned().size());
        counts.put("unresolved", alignment.unresolved().size());
        counts.put("ambiguous", alignment.ambiguous().size());

        Map<String, Object> diagnosticsAlignment = new LinkedHashMap<>();
        diagnosticsAlignment.put("synthetic", alignment.synthetic());
        diagnosticsAlignment.put("unresolved", Metrics.sample(alignment.unresolved(), 20));
        diagnosticsAlignment.put("ambiguous", Metrics.sample(alignment.ambiguous(), 20));
        diagnosticsAlignment.put("unaligned", Metrics.sample(alignment.unaligned(), 20));
        diagnosticsAlignment.put("offset_inclusive", Metrics.sample(alignment.offsetInclusive(), 20));
        Map<String, Object> diagnostics = new LinkedHashMap<>();
        diagnostics.put("alignment", diagnosticsAlignment);
        diagnostics.put("warnings", warnings);

        Map<String, Object> inputs = new LinkedHashMap<>();
        inputs.put("chunks", AnalysisIo.displayPath(chunksPath));
        try {
            inputs.put("chunks_sha256", Sha256.ofFile(chunksPath));
        } catch (IOException e) {
            throw AnalysisException.config("cannot hash chunks " + chunksPath + ": " + e.getMessage(), e);
        }

        Map<String, Object> data = new LinkedHashMap<>();
        data.put("name", name);
        data.put("inputs", inputs);
        data.put("counts", counts);
        data.put("sizes", sizes);
        data.put("chars_field_semantics", alignment.charsField());
        data.put("histogram", Metrics.histogram(sizesCodePoints, histogramEdges));
        data.put("coverage", coverage);
        data.put("duplication", duplication);
        data.put("boundaries", boundaries);
        data.put("context_loss", contextLoss);
        data.put("index", indexPayload);
        data.put("semantic_context_loss", semantic);
        data.put("diagnostics", diagnostics);
        data.put("strict_issues", strictIssues(name, alignment, indexPayload, strict));

        // Служебный векторный кэш не сериализуется в отчёт.
        indexPayload.remove("_vectors");
        return new StrategyResult(name, data, List.copyOf(warnings),
                (List<String>) data.get("strict_issues"));
    }

    // ------------------------------------------------------------------
    // coverage / duplication
    // ------------------------------------------------------------------

    static Map<String, Object> coverageMetrics(List<ChunkRecord> chunks, CorpusModel corpus) {
        Map<String, Map<String, Object>> perDoc = new LinkedHashMap<>();
        for (CorpusModel.Document document : corpus.documents()) {
            Map<String, Object> row = new LinkedHashMap<>();
            row.put("path", document.reportPath());
            row.put("format", document.format());
            row.put("source_type", document.sourceType());
            row.put("source_chars", document.charsCodePoints());
            row.put("source_utf16", document.charsUtf16());
            row.put("chunks", 0);
            row.put("aligned_chunks", 0);
            row.put("covered_chars", 0);
            row.put("chunk_chars", 0);
            row.put("overlap_chars", 0);
            row.put("coverage", null);
            row.put("overlap_ratio", null);
            row.put("gaps", 0);
            row.put("largest_gap_chars", 0);
            row.put("largest_gap_lines", null);
            perDoc.put(document.manifestPath(), row);
        }
        Map<String, List<int[]>> intervals = new LinkedHashMap<>();
        long totalChunkChars = 0;
        for (ChunkRecord chunk : chunks) {
            if (chunk.doc == null || chunk.startOffset == null || chunk.endOffset == null) {
                continue;
            }
            Map<String, Object> row = perDoc.get(chunk.doc.manifestPath());
            row.put("chunks", (Integer) row.get("chunks") + 1);
            row.put("aligned_chunks", (Integer) row.get("aligned_chunks") + 1);
            intervals.computeIfAbsent(chunk.doc.manifestPath(), ignored -> new ArrayList<>())
                    .add(new int[]{chunk.startOffset, chunk.endOffset});
            totalChunkChars += chunk.charsCodePoints;
        }
        long coveredTotal = 0;
        long overlapTotal = 0;
        long trailingNewlineUncovered = 0;
        for (CorpusModel.Document document : corpus.documents()) {
            Map<String, Object> row = perDoc.get(document.manifestPath());
            List<int[]> docIntervals = intervals.getOrDefault(document.manifestPath(), List.of());
            List<int[]> merged = Metrics.mergeIntervals(docIntervals);
            long covered = merged.stream().mapToLong(item -> (long) item[1] - item[0]).sum();
            long chunkChars = docIntervals.stream().mapToLong(item -> (long) item[1] - item[0]).sum();
            long overlap = Math.max(0, chunkChars - covered);
            List<int[]> gaps = Metrics.complementIntervals(merged, document.charsCodePoints());
            int[] largest = new int[]{0, 0};
            for (int[] gap : gaps) {
                if (gap[1] - gap[0] > largest[1] - largest[0]) {
                    largest = gap;
                }
            }
            row.put("covered_chars", covered);
            row.put("chunk_chars", chunkChars);
            row.put("overlap_chars", overlap);
            row.put("coverage", Metrics.roundRatio(covered, document.charsCodePoints()));
            row.put("overlap_ratio", Metrics.roundRatio(overlap, chunkChars));
            row.put("gaps", gaps.size());
            row.put("largest_gap_chars", largest[1] - largest[0]);
            if (largest[1] > largest[0]) {
                row.put("largest_gap_lines", List.of(
                        offsetToLine(document.text(), largest[0]),
                        offsetToLine(document.text(), Math.max(largest[0], largest[1] - 1))));
            }
            long uncovered = (long) document.charsCodePoints() - covered;
            long trailing = 0;
            for (int[] gap : gaps) {
                if (gap[1] == document.charsCodePoints()) {
                    String gapText = CodePoints.substring(document.text(), gap[0], gap[1]);
                    if (!gapText.isEmpty() && isOnlyNewlines(gapText)) {
                        trailing += CodePoints.length(gapText);
                    }
                }
            }
            row.put("uncovered_chars", uncovered);
            row.put("uncovered_trailing_newline_chars", trailing);
            row.put("uncovered_other_chars", uncovered - trailing);
            trailingNewlineUncovered += trailing;
            coveredTotal += covered;
            overlapTotal += overlap;
        }
        long filesWithChunks = perDoc.values().stream()
                .filter(row -> (Integer) row.get("aligned_chunks") > 0).count();
        long filesCovered = perDoc.values().stream()
                .filter(row -> (Long) row.get("covered_chars") > 0).count();
        long sourceChars = corpus.totalCharsCodePoints();
        long uncoveredChars = sourceChars - coveredTotal;
        Double coverage = Metrics.roundRatio(coveredTotal, sourceChars);
        Map<String, Object> result = new LinkedHashMap<>();
        result.put("method", "union of exact source slices from aligned, non-synthetic chunks");
        result.put("documents_total", corpus.documents().size());
        result.put("documents_with_aligned_chunks", filesWithChunks);
        result.put("documents_covered", filesCovered);
        result.put("source_chars", sourceChars);
        result.put("source_utf16", corpus.totalCharsUtf16());
        result.put("manifest_chars", corpus.manifestChars());
        result.put("page_marker_chars", corpus.pageMarkerChars());
        result.put("page_markers", corpus.pageMarkerCount());
        result.put("covered_chars", coveredTotal);
        result.put("uncovered_chars", uncoveredChars);
        result.put("uncovered_trailing_newline_chars", trailingNewlineUncovered);
        result.put("uncovered_other_chars", uncoveredChars - trailingNewlineUncovered);
        result.put("coverage", coverage);
        result.put("coverage_pct", coverage == null ? null : Metrics.round(coverage * 100, 4));
        result.put("coverage_display", Metrics.formatCoveragePct(coverage));
        result.put("chunk_chars", totalChunkChars);
        result.put("overlap_chars", overlapTotal);
        result.put("overlap_ratio", Metrics.roundRatio(overlapTotal, totalChunkChars));
        List<Map<String, Object>> perDocument = new ArrayList<>();
        for (CorpusModel.Document document : corpus.documents()) {
            perDocument.add(perDoc.get(document.manifestPath()));
        }
        result.put("per_document", perDocument);
        return result;
    }

    private static boolean isOnlyNewlines(String text) {
        for (int index = 0; index < text.length(); index++) {
            char c = text.charAt(index);
            if (c != '\n' && c != '\r') {
                return false;
            }
        }
        return true;
    }

    private static int offsetToLine(String text, int codePointOffset) {
        int line = 1;
        for (int index = 0; index < codePointOffset; index++) {
            if (CodePoints.codePointAt(text, index) == '\n') {
                line++;
            }
        }
        int lineCount = (int) text.chars().filter(ch -> ch == '\n').count() + 1;
        return Math.max(1, Math.min(lineCount, line));
    }

    static Map<String, Object> duplicationMetrics(List<ChunkRecord> chunks) {
        Map<String, List<ChunkRecord>> groups = new LinkedHashMap<>();
        for (ChunkRecord chunk : chunks) {
            if (chunk.text.strip().isEmpty()) {
                continue;
            }
            groups.computeIfAbsent(sha256Text(chunk.text), ignored -> new ArrayList<>()).add(chunk);
        }
        Map<String, List<ChunkRecord>> duplicates = new LinkedHashMap<>();
        for (Map.Entry<String, List<ChunkRecord>> entry : groups.entrySet()) {
            if (entry.getValue().size() > 1) {
                duplicates.put(entry.getKey(), entry.getValue());
            }
        }
        int records = duplicates.values().stream().mapToInt(List::size).sum();
        int largest = duplicates.values().stream().mapToInt(List::size).max().orElse(0);
        List<Map<String, Object>> details = new ArrayList<>();
        List<Map.Entry<String, List<ChunkRecord>>> ordered = new ArrayList<>(duplicates.entrySet());
        ordered.sort((left, right) -> {
            int byCount = Integer.compare(right.getValue().size(), left.getValue().size());
            return byCount != 0 ? byCount : left.getKey().compareTo(right.getKey());
        });
        for (Map.Entry<String, List<ChunkRecord>> entry : ordered) {
            List<ChunkRecord> items = entry.getValue();
            Map<String, Object> detail = new LinkedHashMap<>();
            detail.put("text_sha256", entry.getKey());
            detail.put("count", items.size());
            detail.put("chars", items.get(0).charsCodePoints);
            detail.put("chunk_ids", Metrics.sample(items.stream().map(item -> item.chunkId).toList(), 20));
            List<String> paths = new ArrayList<>(new TreeSet<>(items.stream()
                    .map(item -> item.path != null ? item.path : item.file != null ? item.file : "")
                    .toList()));
            detail.put("paths", Metrics.sample(paths, 20));
            details.add(detail);
        }
        Map<String, Object> result = new LinkedHashMap<>();
        result.put("method", "exact text SHA-256 across all chunk records (including synthetic)");
        result.put("groups", duplicates.size());
        result.put("records_in_groups", records);
        result.put("largest_group", largest);
        result.put("groups_detail", Metrics.sample(details, 10));
        return result;
    }

    private static String sha256Text(String text) {
        return Sha256.ofBytes(text.getBytes(java.nio.charset.StandardCharsets.UTF_8));
    }

    // ------------------------------------------------------------------
    // boundaries
    // ------------------------------------------------------------------

    private static final class KindStats {
        int eligible;
        int breaks;
        int constructs;
        final Set<String> chunks = new LinkedHashSet<>();
    }

    private record BoundaryOwner(ChunkRecord chunk, String role) {
    }

    static Map<String, Object> boundaryMetrics(List<ChunkRecord> chunks, CorpusModel corpus) {
        Map<String, Set<Integer>> perDoc = new LinkedHashMap<>();
        Map<String, Map<Integer, BoundaryOwner>> owners = new LinkedHashMap<>();
        int events = 0;
        for (ChunkRecord chunk : chunks) {
            if (chunk.doc == null || chunk.startOffset == null || chunk.endOffset == null) {
                continue;
            }
            CorpusModel.Document document = chunk.doc;
            List<Map.Entry<Integer, String>> boundaries = List.of(
                    Map.entry(chunk.startOffset, "start"),
                    Map.entry(chunk.endOffset, "end"));
            for (Map.Entry<Integer, String> boundary : boundaries) {
                int offset = boundary.getKey();
                if (offset <= 0 || offset >= document.charsCodePoints()) {
                    continue;
                }
                events++;
                perDoc.computeIfAbsent(document.manifestPath(), ignored -> new LinkedHashSet<>())
                        .add(offset);
                owners.computeIfAbsent(document.manifestPath(), ignored -> new LinkedHashMap<>())
                        .putIfAbsent(offset, new BoundaryOwner(chunk, boundary.getValue()));
            }
        }
        int uniqueBoundaries = perDoc.values().stream().mapToInt(Set::size).sum();

        Map<String, List<TextStructures.Span>> tables = new LinkedHashMap<>();
        Map<String, List<TextStructures.Span>> lists = new LinkedHashMap<>();
        Map<String, List<TextStructures.Span>> methods = new LinkedHashMap<>();
        for (CorpusModel.Document document : corpus.documents()) {
            tables.put(document.manifestPath(), TextStructures.tableBlocks(document.text()));
            lists.put(document.manifestPath(), TextStructures.listBlocks(document.text()));
            if ("java".equals(document.format())) {
                methods.put(document.manifestPath(), TextStructures.javaMethodRanges(document.text()));
            }
        }
        Map<String, KindStats> kinds = new LinkedHashMap<>();
        for (String kind : BOUNDARY_KINDS) {
            kinds.put(kind, new KindStats());
        }
        List<Map<String, Object>> violations = new ArrayList<>();
        for (CorpusModel.Document document : corpus.documents()) {
            boolean prose = ("markdown".equals(document.format()) || "pdf".equals(document.format()))
                    && !"code".equals(document.sourceType());
            List<Integer> docBoundaries = new ArrayList<>(perDoc.getOrDefault(
                    document.manifestPath(), Set.of()));
            docBoundaries.sort(Integer::compareTo);
            if (prose) {
                kinds.get("sentence").eligible += docBoundaries.size();
            }
            if ("java".equals(document.format())) {
                kinds.get("java_method").eligible += docBoundaries.size();
                kinds.get("java_method").constructs += methods
                        .getOrDefault(document.manifestPath(), List.of()).size();
            }
            List<TextStructures.Span> docTables = tables.getOrDefault(document.manifestPath(), List.of());
            List<TextStructures.Span> docLists = lists.getOrDefault(document.manifestPath(), List.of());
            if (prose && !docTables.isEmpty()) {
                kinds.get("markdown_table").eligible += docBoundaries.size();
                kinds.get("markdown_table").constructs += docTables.size();
            }
            if (prose && !docLists.isEmpty()) {
                kinds.get("markdown_list").eligible += docBoundaries.size();
                kinds.get("markdown_list").constructs += docLists.size();
            }
            int utf16Length = document.text().length();
            for (int offset : docBoundaries) {
                BoundaryOwner owner = owners.get(document.manifestPath()).get(offset);
                int line = CodePoints.lineNumber(document.text(), offset);
                int utf16Offset = CodePoints.utf16Index(document.text(), offset);
                if (prose && !TextStructures.isSentenceBoundary(document.text(), offset)) {
                    recordViolation(kinds, violations, "sentence", owner, document,
                            offset, line, "inside a sentence");
                }
                if ("java".equals(document.format())) {
                    TextStructures.Span method = methods.getOrDefault(document.manifestPath(), List.of())
                            .stream().filter(item -> item.startUtf16() < utf16Offset
                                    && utf16Offset < item.endUtf16()).findFirst().orElse(null);
                    if (method != null) {
                        recordViolation(kinds, violations, "java_method", owner, document,
                                offset, line, "inside " + method.description());
                    }
                }
                if (prose) {
                    TextStructures.Span table = docTables.stream()
                            .filter(item -> item.startUtf16() < utf16Offset
                                    && utf16Offset < item.endUtf16()).findFirst().orElse(null);
                    if (table != null) {
                        recordViolation(kinds, violations, "markdown_table", owner, document,
                                offset, line, "inside " + table.description());
                    }
                    TextStructures.Span list = docLists.stream()
                            .filter(item -> item.startUtf16() < utf16Offset
                                    && utf16Offset < item.endUtf16()).findFirst().orElse(null);
                    if (list != null) {
                        recordViolation(kinds, violations, "markdown_list", owner, document,
                                offset, line, "inside " + list.description());
                    }
                }
            }
        }
        Map<String, Object> result = new LinkedHashMap<>();
        result.put("boundary_events", events);
        result.put("unique_boundaries", uniqueBoundaries);
        result.put("deduplicated_by_offset", events - uniqueBoundaries);
        result.put("method", "boundaries are chunk start/end source offsets; identical offsets from "
                + "overlapping chunks are deduplicated before classification");
        Map<String, Object> kindResults = new LinkedHashMap<>();
        for (String kind : BOUNDARY_KINDS) {
            KindStats stats = kinds.get(kind);
            Map<String, Object> value = new LinkedHashMap<>();
            value.put("eligible_boundaries", stats.eligible);
            value.put("breaks", stats.breaks);
            value.put("rate", Metrics.roundRatio(stats.breaks, stats.eligible));
            value.put("constructs", stats.constructs);
            value.put("chunks_with_break", stats.chunks.size());
            kindResults.put(kind, value);
        }
        result.put("kinds", kindResults);
        result.put("violations", violations);
        return result;
    }

    private static void recordViolation(Map<String, KindStats> kinds,
                                        List<Map<String, Object>> violations,
                                        String kind, BoundaryOwner owner,
                                        CorpusModel.Document document, int offset, int line,
                                        String context) {
        KindStats stats = kinds.get(kind);
        stats.breaks++;
        stats.chunks.add(owner.chunk().chunkId);
        Map<String, Object> violation = new LinkedHashMap<>();
        violation.put("kind", kind);
        violation.put("chunk_id", owner.chunk().chunkId);
        violation.put("path", document.reportPath());
        violation.put("start_line", owner.chunk().startLine);
        violation.put("end_line", owner.chunk().endLine);
        violation.put("boundary_offset", offset);
        violation.put("boundary_line", line);
        violation.put("boundary_role", owner.role());
        violation.put("context", context);
        violation.put("chunk_text", owner.chunk().text);
        violation.put("chunk_start", owner.chunk().startOffset);
        violations.add(violation);
    }

    // ------------------------------------------------------------------
    // context loss
    // ------------------------------------------------------------------

    static Map<String, Object> contextLossMetrics(List<ChunkRecord> chunks) {
        Map<String, Object> docFamily = new LinkedHashMap<>();
        docFamily.put("eligible", 0);
        docFamily.put("text_loss", 0);
        docFamily.put("effective_loss", 0);
        docFamily.put("heading_missing", 0);
        docFamily.put("sentence_start_missing", 0);
        docFamily.put("heading_compensated", 0);
        Map<String, Object> codeFamily = new LinkedHashMap<>();
        codeFamily.put("eligible", 0);
        codeFamily.put("text_loss", 0);
        codeFamily.put("effective_loss", 0);
        codeFamily.put("declaration_missing", 0);
        codeFamily.put("declaration_compensated", 0);
        int excludedSynthetic = 0;
        for (ChunkRecord chunk : chunks) {
            if (chunk.synthetic || chunk.doc == null || chunk.startOffset == null) {
                if (chunk.synthetic) {
                    excludedSynthetic++;
                }
                continue;
            }
            CorpusModel.Document document = chunk.doc;
            boolean prose = ("markdown".equals(document.format()) || "pdf".equals(document.format()))
                    && !"code".equals(document.sourceType());
            if (prose) {
                increment(docFamily, "eligible");
                boolean headingMissing = !TextStructures.hasHeading(chunk.text);
                boolean sentenceMissing = !TextStructures.isSentenceBoundary(
                        document.text(), chunk.startOffset);
                boolean metadataHeading = nonBlank(chunk.title) || nonBlank(chunk.section);
                boolean textLoss = headingMissing || sentenceMissing;
                boolean effectiveLoss = sentenceMissing || (headingMissing && !metadataHeading);
                if (headingMissing) {
                    increment(docFamily, "heading_missing");
                }
                if (sentenceMissing) {
                    increment(docFamily, "sentence_start_missing");
                }
                if (headingMissing && metadataHeading) {
                    increment(docFamily, "heading_compensated");
                }
                if (textLoss) {
                    increment(docFamily, "text_loss");
                }
                if (effectiveLoss) {
                    increment(docFamily, "effective_loss");
                }
            } else if ("java".equals(document.format())) {
                increment(codeFamily, "eligible");
                boolean declarationMissing = !TextStructures.hasDeclarationPrefix(chunk.text);
                boolean metadataSymbol = nonBlank(chunk.symbol) || nonBlank(chunk.fqn);
                if (declarationMissing) {
                    increment(codeFamily, "declaration_missing");
                }
                if (declarationMissing && metadataSymbol) {
                    increment(codeFamily, "declaration_compensated");
                }
                if (declarationMissing) {
                    increment(codeFamily, "text_loss");
                }
                if (declarationMissing && !metadataSymbol) {
                    increment(codeFamily, "effective_loss");
                }
            }
        }
        long eligible = (Integer) docFamily.get("eligible") + (Integer) codeFamily.get("eligible");
        long textLoss = (Integer) docFamily.get("text_loss") + (Integer) codeFamily.get("text_loss");
        long effectiveLoss = (Integer) docFamily.get("effective_loss")
                + (Integer) codeFamily.get("effective_loss");
        Map<String, Object> result = new LinkedHashMap<>();
        result.put("method", "text loss: document chunk missing a Markdown heading, or starting "
                + "mid-sentence, or Java chunk not starting at a declaration; effective loss "
                + "additionally credits metadata (title/section for docs, symbol/fqn for Java) "
                + "that restores the missing context");
        result.put("eligible_chunks", eligible);
        Map<String, Object> text = new LinkedHashMap<>();
        text.put("chunks", textLoss);
        text.put("ratio", Metrics.roundRatio(textLoss, eligible));
        result.put("text_loss", text);
        Map<String, Object> effective = new LinkedHashMap<>();
        effective.put("chunks", effectiveLoss);
        effective.put("ratio", Metrics.roundRatio(effectiveLoss, eligible));
        result.put("effective_loss", effective);
        result.put("compensated_chunks", textLoss - effectiveLoss);
        docFamily.put("text_loss_ratio", Metrics.roundRatio((Integer) docFamily.get("text_loss"),
                (Integer) docFamily.get("eligible")));
        docFamily.put("effective_loss_ratio", Metrics.roundRatio((Integer) docFamily.get("effective_loss"),
                (Integer) docFamily.get("eligible")));
        codeFamily.put("text_loss_ratio", Metrics.roundRatio((Integer) codeFamily.get("text_loss"),
                (Integer) codeFamily.get("eligible")));
        codeFamily.put("effective_loss_ratio", Metrics.roundRatio((Integer) codeFamily.get("effective_loss"),
                (Integer) codeFamily.get("eligible")));
        result.put("doc", docFamily);
        result.put("code", codeFamily);
        result.put("excluded_synthetic", excludedSynthetic);
        return result;
    }

    private static void increment(Map<String, Object> map, String key) {
        map.put(key, (Integer) map.get(key) + 1);
    }

    private static boolean nonBlank(String value) {
        return value != null && !value.isBlank();
    }

    // ------------------------------------------------------------------
    // indexes / vectors / semantic
    // ------------------------------------------------------------------

    private record VectorData(Map<String, List<Double>> vectors, Map<String, Object> diagnostics) {
    }

    static Map<String, Object> loadStrategyIndex(Path indexDir, Path chunksPath,
                                                 List<ChunkRecord> chunks, List<String> warnings) {
        Map<String, Object> payload = new LinkedHashMap<>();
        if (indexDir == null) {
            payload.put("provided", false);
            payload.put("available", false);
            payload.put("reason", "index directory not provided");
            payload.put("_vectors", Map.of());
            return payload;
        }
        payload.put("provided", true);
        payload.put("dir", AnalysisIo.displayPath(indexDir));
        payload.put("available", false);
        payload.put("meta", null);
        payload.put("vectors_source", null);
        payload.put("vectors", null);
        payload.put("cross_check", Map.of());
        List<String> indexWarnings = new ArrayList<>();
        payload.put("warnings", indexWarnings);
        if (!Files.isDirectory(indexDir)) {
            String message = "index directory not found: " + AnalysisIo.displayPath(indexDir);
            indexWarnings.add(message);
            warnings.add(message);
            payload.put("_vectors", Map.of());
            return payload;
        }
        Path metaPath = indexDir.resolve("index-meta.json");
        JsonNode meta = null;
        if (Files.isRegularFile(metaPath)) {
            try {
                JsonNode loaded = FixedChunker.MAPPER.readTree(CodePoints.readUtf8(metaPath));
                if (loaded != null && loaded.isObject()) {
                    meta = loaded;
                } else {
                    indexWarnings.add("index-meta.json is not a JSON object");
                }
            } catch (IOException e) {
                indexWarnings.add("cannot read index-meta.json: " + e.getMessage());
            }
        } else {
            indexWarnings.add("index-meta.json not found");
        }
        String chunksDisplay = AnalysisIo.displayPath(chunksPath);
        Map<String, Object> metaView = null;
        if (meta != null) {
            metaView = new LinkedHashMap<>();
            for (String key : List.of("dim", "embedder", "maxTokens", "chunks", "embedded",
                    "fromCache", "chunksFile")) {
                if (!meta.has(key) || meta.get(key).isNull()) {
                    continue;
                }
                metaView.put(key, key.equals("chunksFile") ? chunksDisplay : jsonScalar(meta.get(key)));
            }
        }
        payload.put("meta", metaView);
        Integer expectedDim = meta != null && meta.path("dim").isIntegralNumber()
                ? meta.get("dim").asInt() : null;

        Map<String, List<Double>> vectors = new LinkedHashMap<>();
        Path vectorsJsonl = indexDir.resolve("vectors.jsonl");
        if (Files.isRegularFile(vectorsJsonl)) {
            VectorData data = readVectorsJsonl(vectorsJsonl);
            vectors = data.vectors();
            payload.put("vectors_source", "vectors.jsonl");
            payload.put("vectors", data.diagnostics());
        } else {
            boolean hasBin = Files.isRegularFile(indexDir.resolve("vectors.bin"))
                    || Files.isRegularFile(indexDir.resolve("embeddings.bin"));
            if (hasBin) {
                indexWarnings.add("vectors.bin/embeddings.bin found; Java comparison reads vectors.jsonl only");
            } else {
                indexWarnings.add("vectors.jsonl and vectors.bin are both missing");
            }
        }

        Set<String> chunkIds = new TreeSet<>();
        for (ChunkRecord chunk : chunks) {
            chunkIds.add(chunk.chunkId);
        }
        Set<String> vectorIds = new TreeSet<>(vectors.keySet());
        List<String> missing = new ArrayList<>();
        for (String id : chunkIds) {
            if (!vectorIds.contains(id)) {
                missing.add(id);
            }
        }
        List<String> extra = new ArrayList<>();
        for (String id : vectorIds) {
            if (!chunkIds.contains(id)) {
                extra.add(id);
            }
        }
        List<Integer> dims = new TreeSet<>(vectors.values().stream().map(List::size).toList())
                .stream().toList();
        boolean dimMatch = expectedDim == null
                || (dims.size() == 1 && dims.get(0).equals(expectedDim));
        Path chunksJsonl = indexDir.resolve("chunks.jsonl");
        Integer indexChunkCount = null;
        if (Files.isRegularFile(chunksJsonl)) {
            try {
                int count = 0;
                for (AnalysisIo.RawLine line : AnalysisIo.readLines(chunksJsonl)) {
                    if (!line.text().isBlank()) {
                        count++;
                    }
                }
                indexChunkCount = count;
            } catch (IOException e) {
                indexWarnings.add("cannot read chunks.jsonl: " + e.getMessage());
            }
        }
        Map<String, Object> crossCheck = new LinkedHashMap<>();
        crossCheck.put("dims", dims);
        crossCheck.put("meta_dim", expectedDim);
        crossCheck.put("dim_match", dimMatch);
        crossCheck.put("chunk_ids", chunkIds.size());
        crossCheck.put("vector_ids", vectorIds.size());
        crossCheck.put("missing_vectors", Metrics.sample(missing, 20));
        crossCheck.put("missing_vectors_count", missing.size());
        crossCheck.put("extra_vectors", Metrics.sample(extra, 20));
        crossCheck.put("extra_vectors_count", extra.size());
        crossCheck.put("index_chunks_jsonl_records", indexChunkCount);
        crossCheck.put("meta_chunks", meta != null && meta.path("chunks").isIntegralNumber()
                ? meta.get("chunks").asInt() : null);
        boolean chunksCountMatch = (indexChunkCount == null || indexChunkCount == chunks.size())
                && (!(meta != null && meta.path("chunks").isIntegralNumber())
                || meta.get("chunks").asInt() == chunks.size());
        crossCheck.put("chunks_count_match", chunksCountMatch);
        if (!missing.isEmpty()) {
            indexWarnings.add(missing.size() + " chunk(s) have no exported vector");
        }
        if (!extra.isEmpty()) {
            indexWarnings.add(extra.size() + " exported vector(s) do not match chunk ids");
        }
        if (!dimMatch) {
            indexWarnings.add("vector dims " + dims + " do not match index-meta dim " + expectedDim);
        }
        if (indexChunkCount != null && indexChunkCount != chunks.size()) {
            indexWarnings.add("index chunks.jsonl has " + indexChunkCount
                    + " records, chunks input has " + chunks.size());
        }
        payload.put("cross_check", crossCheck);
        payload.put("available", !vectors.isEmpty());
        warnings.addAll(indexWarnings);
        payload.put("_vectors", vectors);
        return payload;
    }

    private static Object jsonScalar(JsonNode node) {
        if (node.isIntegralNumber() && node.canConvertToInt()) {
            return node.asInt();
        }
        if (node.isNumber()) {
            return node.asDouble();
        }
        if (node.isBoolean()) {
            return node.asBoolean();
        }
        return node.asText();
    }

    static VectorData readVectorsJsonl(Path path) {
        Map<String, List<Double>> vectors = new LinkedHashMap<>();
        Map<String, Object> diagnostics = new LinkedHashMap<>();
        diagnostics.put("path", AnalysisIo.displayPath(path));
        diagnostics.put("records", 0);
        diagnostics.put("unique_ids", 0);
        diagnostics.put("dims", Map.of());
        List<String> duplicates = new ArrayList<>();
        List<String> parseErrors = new ArrayList<>();
        List<String> nonFinite = new ArrayList<>();
        diagnostics.put("duplicates", duplicates);
        diagnostics.put("parse_errors", parseErrors);
        diagnostics.put("non_finite", nonFinite);
        try {
            for (AnalysisIo.RawLine line : AnalysisIo.readLines(path)) {
                if (line.text().isBlank()) {
                    continue;
                }
                JsonNode row;
                try {
                    row = FixedChunker.MAPPER.readTree(line.text());
                } catch (IOException e) {
                    parseErrors.add("line " + line.number() + ": invalid JSON");
                    continue;
                }
                if (row == null || !row.isObject()) {
                    parseErrors.add("line " + line.number() + ": not an object");
                    continue;
                }
                String chunkId = row.path("chunk_id").isTextual()
                        ? row.get("chunk_id").asText()
                        : row.path("id").isTextual() ? row.get("id").asText() : null;
                JsonNode vectorNode = row.get("vector");
                if (chunkId == null || vectorNode == null || !vectorNode.isArray()) {
                    parseErrors.add("line " + line.number() + ": missing chunk_id/vector");
                    continue;
                }
                List<Double> values = new ArrayList<>();
                boolean numeric = true;
                for (JsonNode value : vectorNode) {
                    if (!value.isNumber()) {
                        numeric = false;
                        break;
                    }
                    values.add(value.asDouble());
                }
                if (!numeric) {
                    parseErrors.add("line " + line.number() + ": non-numeric vector value");
                    continue;
                }
                boolean finite = values.stream().allMatch(value -> Double.isFinite(value));
                if (!finite) {
                    nonFinite.add(chunkId);
                    continue;
                }
                Integer declaredDim = row.path("dim").isIntegralNumber()
                        ? row.get("dim").asInt() : null;
                if (declaredDim != null && declaredDim != values.size()) {
                    parseErrors.add("line " + line.number() + ": dim=" + declaredDim
                            + " != vector length=" + values.size());
                    continue;
                }
                if (vectors.containsKey(chunkId)) {
                    duplicates.add(chunkId);
                    continue;
                }
                vectors.put(chunkId, values);
                diagnostics.put("records", (Integer) diagnostics.get("records") + 1);
            }
        } catch (IOException e) {
            parseErrors.add(e.getMessage());
        }
        diagnostics.put("unique_ids", vectors.size());
        List<Integer> dims = new TreeSet<>(vectors.values().stream().map(List::size).toList())
                .stream().toList();
        Map<String, Integer> dimCounts = new LinkedHashMap<>();
        for (int dim : dims) {
            int count = 0;
            for (List<Double> vector : vectors.values()) {
                if (vector.size() == dim) {
                    count++;
                }
            }
            dimCounts.put(Integer.toString(dim), count);
        }
        diagnostics.put("dims", dimCounts);
        return new VectorData(vectors, diagnostics);
    }

    static Map<String, Object> semanticContextLoss(List<ChunkRecord> chunks,
                                                   Map<String, List<Double>> vectors,
                                                   double threshold) {
        Map<String, Object> result = new LinkedHashMap<>();
        if (vectors.isEmpty()) {
            result.put("available", false);
            result.put("reason", "нет vectors.jsonl в каталоге индекса");
            result.put("threshold", threshold);
            return result;
        }
        Map<String, List<ChunkRecord>> byDoc = new TreeMap<>();
        for (ChunkRecord chunk : chunks) {
            if (chunk.doc == null || chunk.synthetic || chunk.startOffset == null
                    || !vectors.containsKey(chunk.chunkId)) {
                continue;
            }
            byDoc.computeIfAbsent(chunk.doc.manifestPath(), ignored -> new ArrayList<>()).add(chunk);
        }
        List<Double> cosines = new ArrayList<>();
        List<Map<String, Object>> below = new ArrayList<>();
        int files = 0;
        for (Map.Entry<String, List<ChunkRecord>> entry : byDoc.entrySet()) {
            List<ChunkRecord> items = entry.getValue();
            if (items.size() < 2) {
                continue;
            }
            int dim = vectors.get(items.get(0).chunkId).size();
            double[] centroid = new double[dim];
            int valid = 0;
            for (ChunkRecord chunk : items) {
                List<Double> vector = vectors.get(chunk.chunkId);
                if (vector.size() != dim) {
                    continue;
                }
                valid++;
                for (int index = 0; index < dim; index++) {
                    centroid[index] += vector.get(index);
                }
            }
            if (valid < 2) {
                continue;
            }
            for (int index = 0; index < dim; index++) {
                centroid[index] /= valid;
            }
            files++;
            for (ChunkRecord chunk : items) {
                Double value = cosine(vectors.get(chunk.chunkId), centroid);
                if (value == null) {
                    continue;
                }
                cosines.add(value);
                if (value < threshold) {
                    Map<String, Object> item = new LinkedHashMap<>();
                    item.put("chunk_id", chunk.chunkId);
                    item.put("path", chunk.doc != null ? chunk.doc.reportPath() : "");
                    item.put("cosine", Metrics.round(value, 6));
                    below.add(item);
                }
            }
        }
        result.put("available", true);
        result.put("method", "cosine(chunk vector, centroid of all chunk vectors of the same "
                + "source file); files with fewer than 2 chunks are skipped");
        result.put("threshold", threshold);
        result.put("files", files);
        result.put("chunks", cosines.size());
        result.put("below_threshold", below.size());
        result.put("below_threshold_ratio", Metrics.roundRatio(below.size(), cosines.size()));
        result.put("cosine", Metrics.summarizeDouble(cosines));
        result.put("examples", Metrics.sample(below, 20));
        return result;
    }

    private static Double cosine(List<Double> first, double[] second) {
        if (first == null || first.isEmpty() || first.size() != second.length) {
            return null;
        }
        double dot = 0;
        double normFirst = 0;
        double normSecond = 0;
        for (int index = 0; index < first.size(); index++) {
            double left = first.get(index);
            double right = second[index];
            dot += left * right;
            normFirst += left * left;
            normSecond += right * right;
        }
        if (normFirst == 0.0 || normSecond == 0.0) {
            return null;
        }
        return dot / Math.sqrt(normFirst * normSecond);
    }

    // ------------------------------------------------------------------
    // strict
    // ------------------------------------------------------------------

    private static List<String> strictIssues(String name, ChunkAligner.Alignment alignment,
                                             Map<String, Object> indexPayload, boolean strict) {
        List<String> issues = new ArrayList<>();
        if (!strict) {
            return issues;
        }
        for (Map<String, Object> item : alignment.unresolved()) {
            issues.add(name + ": unresolved chunk path " + item.get("chunk_id")
                    + " (" + item.get("path") + ")");
        }
        for (Map<String, Object> item : alignment.ambiguous()) {
            issues.add(name + ": ambiguous chunk path " + item.get("chunk_id"));
        }
        for (Map<String, Object> item : alignment.unaligned()) {
            issues.add(name + ": chunk text is not an exact source slice " + item.get("chunk_id"));
        }
        if (!alignment.duplicateIds().isEmpty()) {
            issues.add(name + ": duplicate chunk ids: " + alignment.duplicateIds().size());
        }
        if (alignment.aligned() == 0) {
            issues.add(name + ": no aligned chunks");
        }
        if (!Boolean.TRUE.equals(indexPayload.get("provided"))) {
            issues.add(name + ": index directory not provided");
        } else if (!Boolean.TRUE.equals(indexPayload.get("available"))) {
            issues.add(name + ": no vectors available in the index directory");
        }
        if (Boolean.TRUE.equals(indexPayload.get("provided")) && indexPayload.get("meta") == null) {
            issues.add(name + ": index-meta.json is missing or unreadable");
        }
        @SuppressWarnings("unchecked")
        Map<String, Object> vectorDiag = (Map<String, Object>) indexPayload.get("vectors");
        if (vectorDiag != null) {
            List<?> parseErrors = (List<?>) vectorDiag.get("parse_errors");
            if (parseErrors != null && !parseErrors.isEmpty()) {
                issues.add(name + ": " + parseErrors.size() + " malformed vectors.jsonl record(s)");
            }
            List<?> duplicates = (List<?>) vectorDiag.get("duplicates");
            if (duplicates != null && !duplicates.isEmpty()) {
                issues.add(name + ": " + duplicates.size() + " duplicate vector id(s)");
            }
            List<?> nonFinite = (List<?>) vectorDiag.get("non_finite");
            if (nonFinite != null && !nonFinite.isEmpty()) {
                issues.add(name + ": " + nonFinite.size() + " non-finite vector(s)");
            }
        }
        @SuppressWarnings("unchecked")
        Map<String, Object> cross = (Map<String, Object>) indexPayload.get("cross_check");
        if (cross != null) {
            if (positive(cross.get("missing_vectors_count"))) {
                issues.add(name + ": " + cross.get("missing_vectors_count")
                        + " chunk(s) without exported vectors");
            }
            if (positive(cross.get("extra_vectors_count"))) {
                issues.add(name + ": " + cross.get("extra_vectors_count")
                        + " exported vector(s) without chunks");
            }
            if (Boolean.FALSE.equals(cross.get("dim_match"))) {
                issues.add(name + ": vector dimension mismatch");
            }
            if (Boolean.FALSE.equals(cross.get("chunks_count_match"))) {
                issues.add(name + ": index chunks.jsonl count mismatch");
            }
        }
        if ((Integer) alignment.charsField().get("mismatch") > 0) {
            issues.add(name + ": " + alignment.charsField().get("mismatch")
                    + " chunk(s) have chars field matching neither code points nor UTF-16 units");
        }
        return List.copyOf(issues);
    }

    private static boolean positive(Object value) {
        return value instanceof Number number && number.longValue() > 0;
    }

    // ------------------------------------------------------------------
    // report / comparison
    // ------------------------------------------------------------------

    static Map<String, Object> buildReport(
            StrategyResult s1,
            StrategyResult s2,
            CorpusModel corpus,
            Path corpusDir,
            Path indexS1,
            Path indexS2,
            List<Integer> histogramEdges,
            double semanticThreshold) {
        Map<String, Object> inputs = new LinkedHashMap<>();
        Map<String, Object> corpusInput = new LinkedHashMap<>();
        corpusInput.put("root", AnalysisIo.displayPath(corpusDir));
        corpusInput.put("manifest_sha256", corpus.manifestSha256());
        corpusInput.put("documents", corpus.documents().size());
        corpusInput.put("source_chars", corpus.totalCharsCodePoints());
        corpusInput.put("source_utf16", corpus.totalCharsUtf16());
        corpusInput.put("manifest_chars", corpus.manifestChars());
        corpusInput.put("page_marker_chars", corpus.pageMarkerChars());
        corpusInput.put("page_markers", corpus.pageMarkerCount());
        corpusInput.put("warnings", corpus.warnings());
        inputs.put("corpus", corpusInput);
        inputs.put("s1", s1.data().get("inputs"));
        inputs.put("s2", s2.data().get("inputs"));
        inputs.put("index_s1", indexS1 == null ? null : AnalysisIo.displayPath(indexS1));
        inputs.put("index_s2", indexS2 == null ? null : AnalysisIo.displayPath(indexS2));

        Map<String, Object> parameters = new LinkedHashMap<>();
        Map<String, Object> sizes = new LinkedHashMap<>();
        sizes.put("code_points", "Python len(text): Unicode scalar values, astral character counts 1");
        sizes.put("utf16", "UTF-16 code units: astral code points count 2 (surrogate pair)");
        sizes.put("words", "len(text.split())");
        parameters.put("sizes", sizes);
        Map<String, Object> p95 = new LinkedHashMap<>();
        p95.put("method", "nearest-rank");
        p95.put("formula", "sorted[ceil(0.95 * n) - 1] (clamped to [1, n])");
        p95.put("quantile", 0.95);
        parameters.put("p95", p95);
        Map<String, Object> histogram = new LinkedHashMap<>();
        histogram.put("unit", "code_points");
        histogram.put("edges", histogramEdges);
        histogram.put("last_bucket", "closed below +inf");
        parameters.put("histogram", histogram);
        Map<String, Object> coverage = new LinkedHashMap<>();
        coverage.put("method", "union of exact source character intervals of aligned non-synthetic chunks");
        coverage.put("overlap", "sum(chunk chars) - union chars; overlap_ratio = overlap / sum(chunk chars)");
        coverage.put("excluded", "synthetic summaries and chunks whose text is not an exact source slice");
        parameters.put("coverage", coverage);
        Map<String, Object> boundaries = new LinkedHashMap<>();
        boundaries.put("sentence", "prose chunk boundary is clean only after . ! ? … or at a "
                + "paragraph/heading/list/table start; abbreviations are not resolved (documented limitation)");
        boundaries.put("java_method", "heuristic method/constructor body ranges from masked Java source; "
                + "a boundary strictly inside a range is a break");
        boundaries.put("markdown_table", "boundary strictly inside a Markdown table block (header+separator+rows)");
        boundaries.put("markdown_list", "boundary strictly inside a consecutive Markdown list block");
        boundaries.put("overlap", "identical boundary offsets from overlapping chunks are deduplicated");
        parameters.put("boundaries", boundaries);
        Map<String, Object> contextLoss = new LinkedHashMap<>();
        contextLoss.put("text", "doc chunk: no Markdown heading or starts mid-sentence; Java chunk: text "
                + "does not start at a declaration. A chunk with any deficit counts once.");
        contextLoss.put("effective", "same deficits, but a missing heading is compensated by non-empty "
                + "title/section metadata and a missing Java declaration by non-empty symbol/fqn");
        contextLoss.put("synthetic", "synthetic=true chunks are excluded");
        parameters.put("context_loss", contextLoss);
        Map<String, Object> semantic = new LinkedHashMap<>();
        semantic.put("method", "cosine(chunk vector, centroid of chunks of the same source file)");
        semantic.put("threshold", semanticThreshold);
        semantic.put("note", "heuristic; computed only when an index directory with vectors is available");
        parameters.put("semantic_context_loss", semantic);
        parameters.put("determinism", "no timestamps, sorted JSON keys, stable CSV/row ordering");

        Map<String, Object> strategies = new LinkedHashMap<>();
        strategies.put("s1", s1.publicData());
        strategies.put("s2", s2.publicData());

        List<String> limitations = List.of(
                "Классификация границ эвристическая: сокращения и inline-code могут давать ложные срабатывания.",
                "Synthetic-сводки (class/process/BPMN) показаны в счётчиках, но исключены из метрик точных срезов.",
                "Текст PDF — это Markdown-проза; маркеры страниц остаются в offsets исходника.",
                "Покрытие сравнивает символьные интервалы, а не семантику; дубликаты по SHA-256 точные, не near-duplicate.",
                "Retrieval-качество в отчёте не измеряется: сравнение геометрии нарезки и сохранности контекста.",
                "Исходные фрагменты не попадают в report.md/report.json; только локальные examples/ (git-ignored).");

        Map<String, Object> report = new LinkedHashMap<>();
        report.put("schema_version", SCHEMA_VERSION);
        report.put("tool", TOOL);
        report.put("version", TOOL_VERSION);
        report.put("inputs", inputs);
        report.put("parameters", parameters);
        report.put("strategies", strategies);
        report.put("comparison", buildComparison(s1.publicData(), s2.publicData()));
        report.put("limitations", limitations);
        report.put("safe_synthetic_examples", safeExamples());
        return report;
    }

    static Map<String, Object> buildComparison(Map<String, Object> s1, Map<String, Object> s2) {
        Map<String, Object> comparison = new LinkedHashMap<>();
        comparison.put("count_delta", getInt(s2, "counts", "records") - getInt(s1, "counts", "records"));
        comparison.put("mean_code_points_delta", Metrics.delta(
                getValue(s1, "sizes", "code_points", "mean"), getValue(s2, "sizes", "code_points", "mean")));
        comparison.put("p95_code_points_delta", Metrics.delta(
                getValue(s1, "sizes", "code_points", "p95"), getValue(s2, "sizes", "code_points", "p95")));
        comparison.put("mean_utf16_delta", Metrics.delta(
                getValue(s1, "sizes", "utf16", "mean"), getValue(s2, "sizes", "utf16", "mean")));
        comparison.put("p95_utf16_delta", Metrics.delta(
                getValue(s1, "sizes", "utf16", "p95"), getValue(s2, "sizes", "utf16", "p95")));
        comparison.put("coverage_ratio_delta", Metrics.delta(
                getValue(s1, "coverage", "coverage"), getValue(s2, "coverage", "coverage")));
        comparison.put("overlap_ratio_delta", Metrics.delta(
                getValue(s1, "coverage", "overlap_ratio"), getValue(s2, "coverage", "overlap_ratio")));
        comparison.put("duplicate_groups_delta", getInt(s2, "duplication", "groups")
                - getInt(s1, "duplication", "groups"));
        comparison.put("text_loss_ratio_delta", Metrics.delta(
                getValue(s1, "context_loss", "text_loss", "ratio"),
                getValue(s2, "context_loss", "text_loss", "ratio")));
        comparison.put("effective_loss_ratio_delta", Metrics.delta(
                getValue(s1, "context_loss", "effective_loss", "ratio"),
                getValue(s2, "context_loss", "effective_loss", "ratio")));
        Map<String, Object> boundaryDeltas = new LinkedHashMap<>();
        for (String kind : BOUNDARY_KINDS) {
            boundaryDeltas.put(kind, Metrics.delta(
                    getValue(s1, "boundaries", "kinds", kind, "rate"),
                    getValue(s2, "boundaries", "kinds", kind, "rate")));
        }
        comparison.put("boundary_rate_delta", boundaryDeltas);
        comparison.put("semantic_below_threshold_ratio_delta", Metrics.delta(
                getValue(s1, "semantic_context_loss", "below_threshold_ratio"),
                getValue(s2, "semantic_context_loss", "below_threshold_ratio")));
        return comparison;
    }

    private static List<Map<String, Object>> safeExamples() {
        List<Map<String, Object>> examples = new ArrayList<>();
        examples.add(example("sentence",
                "«Готово. Новая мысль начинается здесь.» — граница после точки.",
                "«Готово. Но|вая мысль…» — граница внутри слова/предложения."));
        examples.add(example("java_method",
                "void run() {…}\n| void next() {…} — граница между методами.",
                "void run() {\n  int a = 1;\n|  return a;\n} — граница внутри тела метода."));
        examples.add(example("markdown_table",
                "Текст до таблицы.\n|\n| a | b |\n|---|---|",
                "| a | b |\n|---|—|\n| 1 | 2 |\n| 3 | 4 | — граница между строками таблицы."));
        examples.add(example("markdown_list",
                "Вступление.\n|\n- первый пункт\n- второй пункт",
                "- первый пункт\n| - второй пункт\n- третий пункт — граница внутри списка."));
        return examples;
    }

    private static Map<String, Object> example(String kind, String clean, String broken) {
        Map<String, Object> example = new LinkedHashMap<>();
        example.put("kind", kind);
        example.put("clean", clean);
        example.put("break", broken);
        return example;
    }

    // ------------------------------------------------------------------
    // generic access / copy
    // ------------------------------------------------------------------

    @SuppressWarnings("unchecked")
    public static Map<String, Object> deepCopy(Map<String, Object> source) {
        Map<String, Object> copy = new LinkedHashMap<>();
        for (Map.Entry<String, Object> entry : source.entrySet()) {
            copy.put(entry.getKey(), copyValue(entry.getValue()));
        }
        return copy;
    }

    @SuppressWarnings("unchecked")
    private static Object copyValue(Object value) {
        if (value instanceof Map<?, ?> map) {
            Map<String, Object> copy = new LinkedHashMap<>();
            for (Map.Entry<?, ?> entry : map.entrySet()) {
                copy.put(String.valueOf(entry.getKey()), copyValue(entry.getValue()));
            }
            return copy;
        }
        if (value instanceof List<?> list) {
            List<Object> copy = new ArrayList<>();
            for (Object item : list) {
                copy.add(copyValue(item));
            }
            return copy;
        }
        return value;
    }

    static Map<String, Object> publicStrategy(Map<String, Object> strategy) {
        Map<String, Object> publicCopy = deepCopy(strategy);
        @SuppressWarnings("unchecked")
        Map<String, Object> boundaries = (Map<String, Object>) publicCopy.get("boundaries");
        @SuppressWarnings("unchecked")
        List<Map<String, Object>> violations = (List<Map<String, Object>>) boundaries.get("violations");
        for (Map<String, Object> violation : violations) {
            violation.remove("chunk_text");
        }
        return publicCopy;
    }

    @SuppressWarnings("unchecked")
    public static Object getValue(Object root, String... path) {
        Object current = root;
        for (String key : path) {
            if (!(current instanceof Map<?, ?> map)) {
                return null;
            }
            current = map.get(key);
        }
        return current;
    }

    public static int getInt(Object root, String... path) {
        Object value = getValue(root, path);
        return value instanceof Number number ? number.intValue() : 0;
    }

    @SuppressWarnings("unchecked")
    public static Map<String, Object> getMap(Object root, String... path) {
        Object value = getValue(root, path);
        return value instanceof Map<?, ?> map ? (Map<String, Object>) map : Map.of();
    }

    @SuppressWarnings("unchecked")
    public static List<Map<String, Object>> getMapList(Object root, String... path) {
        Object value = getValue(root, path);
        return value instanceof List<?> list ? (List<Map<String, Object>>) list : List.of();
    }
}
