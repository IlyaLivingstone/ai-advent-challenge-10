package com.ilyalivingstone.aiadvent.day21.chunk;

import com.ilyalivingstone.aiadvent.day21.io.Ids;
import com.ilyalivingstone.aiadvent.day21.io.TextLines;
import com.ilyalivingstone.aiadvent.day21.model.Chunk;
import com.ilyalivingstone.aiadvent.day21.model.RawChunk;
import com.ilyalivingstone.aiadvent.day21.scan.CourseCorpusScanner.ScannedFile;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.ArrayList;
import java.util.List;
import java.util.Set;

/**
 * Оркестратор structure-aware нарезки generic-корпуса: выбирает chunker по
 * формату, добавляет path/id и минимальные метаданные дня 21
 * ({@code source}, {@code section}, {@code strategy}, exact offsets, synthetic).
 *
 * <p>Полная модель {@link Chunk} общая для S1 и S2. A3Lab-полей
 * repo/branch/commit здесь нет: единица сканирования — каталог корпуса.</p>
 */
public final class StructureAwareChunker {

    private static final Set<String> SUMMARY_KINDS = Set.of(
            "class", "interface", "enum", "record", "process");

    private final int maxDocChars;
    private final int maxCodeLines;
    private final int maxCodeChars;
    private final MarkdownChunker markdownChunker;
    private final ProcessChunker processChunker;
    private final DiagramChunker diagramChunker;
    private final JavaAstChunker javaChunker;

    public StructureAwareChunker() {
        this(3000, 160, 8000);
    }

    public StructureAwareChunker(int maxDocChars, int maxCodeLines, int maxCodeChars) {
        this.maxDocChars = maxDocChars;
        this.maxCodeLines = maxCodeLines;
        this.maxCodeChars = maxCodeChars;
        this.markdownChunker = new MarkdownChunker(maxDocChars);
        this.processChunker = new ProcessChunker(Math.max(4000, maxDocChars));
        this.diagramChunker = new DiagramChunker(maxDocChars);
        this.javaChunker = new JavaAstChunker(maxCodeLines, maxCodeChars);
    }

    public int maxDocChars() {
        return maxDocChars;
    }

    public int maxCodeLines() {
        return maxCodeLines;
    }

    public int maxCodeChars() {
        return maxCodeChars;
    }

    /** Нарезает все файлы результата сканера; порядок детерминирован. */
    public List<Chunk> chunkAll(String unit, List<ScannedFile> files) throws IOException {
        List<Chunk> chunks = new ArrayList<>();
        for (ScannedFile file : files) {
            chunks.addAll(chunk(unit, file));
        }
        return List.copyOf(chunks);
    }

    /** Нарезает один файл. */
    public List<Chunk> chunk(String unit, ScannedFile file) throws IOException {
        String content = Files.readString(file.absolute(), StandardCharsets.UTF_8);
        String fileName = file.path().contains("/")
                ? file.path().substring(file.path().lastIndexOf('/') + 1) : file.path();
        List<RawChunk> rawChunks;
        if (file.isCode()) {
            rawChunks = javaChunker.chunk(file.absolute(), file.path());
        } else if ("bpmn".equals(file.format())) {
            rawChunks = processChunker.chunk(fileName, content);
        } else if ("puml".equals(file.format()) || "mmd".equals(file.format())) {
            rawChunks = diagramChunker.chunk(fileName, content.lines().toList());
        } else {
            rawChunks = markdownChunker.chunk(fileName, content.lines().toList());
        }
        List<Chunk> chunks = new ArrayList<>(rawChunks.size());
        for (RawChunk raw : rawChunks) {
            chunks.add(toChunk(unit, file, content, raw));
        }
        return List.copyOf(chunks);
    }

    private Chunk toChunk(String unit, ScannedFile file, String source, RawChunk raw) {
        int start = Math.max(1, raw.startLine());
        int end = Math.max(start, raw.endLine());
        TextLines.Slice slice = TextLines.sliceByLines(source, start, end);
        boolean exact = slice.text().equals(raw.text());
        Integer startChar = exact ? TextLines.codePointOffset(source, slice.startUtf16()) : null;
        Integer endChar = exact ? TextLines.codePointOffset(source, slice.endUtf16()) : null;
        boolean synthetic = !exact;
        String syntheticReason = exact ? null : synthesizeReason(raw);
        String title = nonBlank(raw.title(), file.title());
        String section = deriveSection(file, raw, title);
        String id = Ids.chunkId(unit, file.path(), raw.symbolKind(), raw.symbol(), start, end, raw.text());
        return new Chunk(
                id,
                file.path(),
                file.isCode() ? "code" : "doc",
                raw.symbolKind(),
                raw.symbol(),
                raw.fqn(),
                title,
                raw.note(),
                start,
                end,
                raw.text(),
                file.sourceType(),
                section,
                "structured",
                synthetic,
                syntheticReason,
                startChar,
                endChar);
    }

    private static String synthesizeReason(RawChunk raw) {
        if (SUMMARY_KINDS.contains(raw.symbolKind())) {
            return raw.note() != null && !raw.note().isBlank() ? raw.note() : raw.symbolKind() + "-summary";
        }
        if (raw.note() != null && !raw.note().isBlank()) {
            return raw.note();
        }
        return "non-exact-slice";
    }

    private static String deriveSection(ScannedFile file, RawChunk raw, String title) {
        if (!file.isCode()) {
            return title;
        }
        return nonBlank(raw.fqn(), nonBlank(raw.symbol(), title));
    }

    private static String nonBlank(String value, String fallback) {
        return value != null && !value.isBlank() ? value : fallback;
    }
}
