package com.ilyalivingstone.aiadvent.day21.analysis;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.ilyalivingstone.aiadvent.day21.io.Ids;
import com.ilyalivingstone.aiadvent.day21.model.Chunk;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;

/**
 * S2: детерминированная fixed-size нарезка.
 *
 * <p>Окно задаётся в Unicode code points ({@code window_chars=1000},
 * {@code overlap_chars=200}); конец окна выравнивается по последнему
 * {@code \n}, если он попадает в правую половину окна, но жёсткий лимит окна
 * не превышается. Чанк — точный срез исходника: {@code text == source[start:end]}
 * в code points; поле {@code chars} считается в UTF-16 code units.</p>
 *
 * <p>Идентификатор повторяет Python-формулу:
 * {@code sha1("fixed\0path\0start\0end\0sha1(text)")[:16]}.</p>
 */
public final class FixedChunker {

    public static final String STRATEGY = "fixed";
    public static final int DEFAULT_WINDOW = 1000;
    public static final int DEFAULT_OVERLAP = 200;
    public static final ObjectMapper MAPPER = new ObjectMapper();

    /** Параметры окна. */
    public record Config(
            int windowChars,
            int overlapChars,
            boolean newlineAlignment,
            double newlineAlignmentFraction) {

        public Config {
            if (windowChars <= 0) {
                throw AnalysisException.config("config.window_chars must be a positive integer");
            }
            if (overlapChars < 0) {
                throw AnalysisException.config("config.overlap_chars must be a non-negative integer");
            }
            if (overlapChars >= windowChars) {
                throw AnalysisException.config(
                        "config.overlap_chars must be smaller than config.window_chars");
            }
            if (!(newlineAlignmentFraction >= 0.0 && newlineAlignmentFraction <= 1.0)) {
                throw AnalysisException.config(
                        "config.newline_alignment_fraction must be a number in [0, 1]");
            }
        }

        public static Config defaults() {
            return new Config(DEFAULT_WINDOW, DEFAULT_OVERLAP, true, 0.5);
        }
    }

    /** Конфиг-файл: параметры + пути из config/fixed.json. */
    public record FileConfig(Config config, String manifest, String output) {
    }

    /** Точный {@code [start, end)} в code points. */
    public record Span(int start, int end) {

        public int length() {
            return end - start;
        }
    }

    private FixedChunker() {
    }

    /** Читает и валидирует config/fixed.json. */
    public static FileConfig readConfig(Path path) {
        if (!Files.isRegularFile(path)) {
            throw AnalysisException.config("cannot read config " + path + ": file not found");
        }
        JsonNode node;
        try {
            node = MAPPER.readTree(CodePoints.readUtf8(path));
        } catch (IOException e) {
            throw AnalysisException.config("cannot read config " + path + ": " + e.getMessage(), e);
        }
        if (node == null || !node.isObject()) {
            throw AnalysisException.config("config " + path + " must be a JSON object");
        }
        if (node.path("schema_version").asInt(-1) != CorpusModel.SCHEMA_VERSION) {
            throw AnalysisException.config("config: unsupported schema_version");
        }
        if (!"fixed".equals(node.path("strategy").asText())) {
            throw AnalysisException.config("config.strategy must be 'fixed'");
        }
        int window = requireInt(node, "window_chars", "config.window_chars");
        int overlap = requireInt(node, "overlap_chars", "config.overlap_chars");
        if (overlap < 0) {
            throw AnalysisException.config("config.overlap_chars must be a non-negative integer");
        }
        String charsUnit = node.path("chars_unit").asText("unicode-code-points");
        if (!"unicode-code-points".equals(charsUnit)) {
            throw AnalysisException.config("config.chars_unit supports only 'unicode-code-points'");
        }
        JsonNode alignNode = node.path("newline_alignment");
        if (!alignNode.isMissingNode() && !alignNode.isBoolean()) {
            throw AnalysisException.config("config.newline_alignment must be a boolean");
        }
        boolean align = alignNode.isMissingNode() || alignNode.asBoolean();
        JsonNode fractionNode = node.path("newline_alignment_fraction");
        double fraction = 0.5;
        if (!fractionNode.isMissingNode()) {
            if (!fractionNode.isNumber()) {
                throw AnalysisException.config(
                        "config.newline_alignment_fraction must be a number in [0, 1]");
            }
            fraction = fractionNode.asDouble();
        }
        if (node.has("require_exact_slice") && !node.get("require_exact_slice").asBoolean()) {
            throw AnalysisException.config(
                    "config.require_exact_slice must be true: every chunk is an exact slice");
        }
        if (node.has("forbid_synthetic") && !node.get("forbid_synthetic").asBoolean()) {
            throw AnalysisException.config(
                    "config.forbid_synthetic must be true: S2 has no synthetic chunks");
        }
        JsonNode corpus = node.get("corpus");
        if (corpus == null || !corpus.isObject() || !corpus.path("manifest").isTextual()) {
            throw AnalysisException.config("config.corpus.manifest must be a path string");
        }
        String output = node.path("output").asText("");
        if (output.isBlank()) {
            throw AnalysisException.config("config.output must be a non-empty path");
        }
        return new FileConfig(
                new Config(window, overlap, align, fraction),
                corpus.get("manifest").asText(),
                output);
    }

    private static int requireInt(JsonNode node, String field, String label) {
        JsonNode value = node.get(field);
        if (value == null || !value.isIntegralNumber() || !value.canConvertToInt()) {
            throw AnalysisException.config(label + " must be a positive integer");
        }
        return value.asInt();
    }

    /**
     * Детерминированные окна над текстом. Возвращает code-point spans,
     * покрывающие весь контент; завершающий {@code \n} нормализатора не входит
     * ни в один чанк.
     */
    public static List<Span> chunkSpans(String text, int window, int overlap,
                                        boolean align, double fraction) {
        if (window <= 0) {
            throw AnalysisException.config("window must be a positive integer");
        }
        if (overlap < 0 || overlap >= window) {
            throw AnalysisException.config("overlap must satisfy 0 <= overlap < window");
        }
        int[] codePoints = text.codePoints().toArray();
        int length = codePoints.length;
        if (length > 0 && codePoints[length - 1] == '\n') {
            length--;
        }
        if (length <= 0) {
            throw AnalysisException.data("the document has no content besides the trailing newline");
        }
        List<Span> spans = new ArrayList<>();
        int start = 0;
        while (start < length) {
            int limit = Math.min(start + window, length);
            int end = limit;
            if (align && limit < length) {
                int newline = -1;
                for (int index = limit - 1; index >= start; index--) {
                    if (codePoints[index] == '\n') {
                        newline = index;
                        break;
                    }
                }
                if (newline > start && (newline - start) >= (int) (window * fraction)) {
                    end = newline;
                }
            }
            while (end - start > 1 && codePoints[end - 1] == '\n') {
                end--;
            }
            if (end <= start) {
                end = limit;
            }
            spans.add(new Span(start, end));
            if (end >= length) {
                break;
            }
            int nextStart = end - overlap;
            if (nextStart <= start) {
                nextStart = end;
            }
            start = nextStart;
        }
        return List.copyOf(spans);
    }

    /** Python-формула детерминированного id fixed-чанка. */
    public static String chunkId(String path, int start, int end, String text) {
        String textDigest = Ids.sha1(text);
        String material = STRATEGY + '\u0000' + path + '\u0000' + start + '\u0000' + end
                + '\u0000' + textDigest;
        return Ids.sha1(material).substring(0, 16);
    }

    /** Нарезает документ корпуса; возвращает точные срезы с метаданными. */
    public static List<Chunk> chunkDocument(CorpusModel.Document document, Config config) {
        CodePoints.validateSourceText(document.text(), document.reportPath());
        int[] codePoints = document.text().codePoints().toArray();
        List<Span> spans = chunkSpans(document.text(), config.windowChars(),
                config.overlapChars(), config.newlineAlignment(), config.newlineAlignmentFraction());
        List<Chunk> chunks = new ArrayList<>();
        for (Span span : spans) {
            String body = new String(codePoints, span.start(), span.length());
            int startLine = lineNumber(codePoints, span.start());
            int endLine = lineNumber(codePoints, span.end() - 1);
            chunks.add(new Chunk(
                    chunkId(document.reportPath(), span.start(), span.end(), body),
                    document.reportPath(),
                    "code".equals(document.sourceType()) ? "code" : "doc",
                    "fixed-window",
                    null,
                    null,
                    document.title(),
                    null,
                    startLine,
                    endLine,
                    body,
                    document.sourceType(),
                    document.title(),
                    STRATEGY,
                    false,
                    null,
                    span.start(),
                    span.end()));
        }
        return List.copyOf(chunks);
    }

    private static int lineNumber(int[] codePoints, int offset) {
        int line = 1;
        for (int index = 0; index < offset; index++) {
            if (codePoints[index] == '\n') {
                line++;
            }
        }
        return line;
    }
}
