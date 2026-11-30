package com.ilyalivingstone.aiadvent.day21.analysis;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.ilyalivingstone.aiadvent.day21.io.PathSafety;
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
import java.util.TreeSet;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.stream.Stream;

/**
 * Модель корпуса для analysis-слоя: manifest + нормализованные документы.
 *
 * <p>Повторяет семантику прежних Python-скриптов сравнения/метаданных
 * (удалены в t4): пути в манифесте содержат префикс единицы
 * ({@code rc-robot/course-corpus/}), а чанки и отчёт используют unit-relative
 * путь. Документы без файла на диске остаются в {@link #declaredPaths()}, но
 * не попадают в {@link #documents()}.</p>
 */
public final class CorpusModel {

    public static final int SCHEMA_VERSION = 1;
    public static final Set<String> SOURCE_TYPES = Set.of("readme", "article", "pdf", "code");
    private static final ObjectMapper MAPPER = new ObjectMapper();
    private static final Pattern PAGE_MARKER = Pattern.compile("<!-- page: \\d+ -->\\n?");

    /** Нормализованный документ корпуса. */
    public record Document(
            String manifestPath,
            String reportPath,
            Path filePath,
            String text,
            String format,
            String sourceType,
            String title,
            Integer declaredChars,
            Integer pages) {

        public int charsCodePoints() {
            return CodePoints.length(text);
        }

        public int charsUtf16() {
            return CodePoints.utf16Units(text);
        }
    }

    /** Результат сопоставления пути чанка с документом корпуса. */
    public record Resolution(Document document, String method, List<Document> matches) {
    }

    private final Path root;
    private final JsonNode manifest;
    private final String unit;
    private final String unitName;
    private final String prefix;
    private final LinkedHashMap<String, Document> documents;
    private final LinkedHashSet<String> declaredPaths;
    private final List<String> warnings;
    private final String manifestSha256;

    private CorpusModel(Path root, JsonNode manifest, String unit,
                        LinkedHashMap<String, Document> documents,
                        LinkedHashSet<String> declaredPaths,
                        List<String> warnings, String manifestSha256) {
        this.root = root;
        this.manifest = manifest;
        this.unit = unit;
        this.unitName = unit == null ? null : unit.substring(unit.lastIndexOf('/') + 1);
        this.prefix = unit == null ? null : unit + "/";
        this.documents = documents;
        this.declaredPaths = declaredPaths;
        this.warnings = warnings;
        this.manifestSha256 = manifestSha256;
    }

    /** Загружает manifest.json; отсутствующие документы отражаются в warnings. */
    public static CorpusModel fromManifest(Path manifestPath) {
        Path absolute = manifestPath.toAbsolutePath().normalize();
        if (!Files.isRegularFile(absolute)) {
            throw AnalysisException.config("manifest is missing: " + manifestPath);
        }
        JsonNode payload;
        try {
            payload = MAPPER.readTree(CodePoints.readUtf8(absolute));
        } catch (IOException e) {
            throw AnalysisException.config("cannot read manifest " + manifestPath + ": " + e.getMessage(), e);
        }
        if (payload == null || !payload.isObject()) {
            throw AnalysisException.config("manifest " + manifestPath + " must be a JSON object");
        }
        if (payload.path("schema_version").asInt(-1) != SCHEMA_VERSION) {
            throw AnalysisException.config(
                    "manifest " + manifestPath + " has an unsupported schema_version");
        }
        JsonNode corpusNode = payload.get("corpus");
        if (corpusNode == null || !corpusNode.isObject()) {
            throw AnalysisException.config("manifest.corpus must be an object");
        }
        JsonNode unitNode = corpusNode.get("unit");
        if (unitNode == null || !unitNode.isTextual() || !unitNode.asText().contains("/")) {
            throw AnalysisException.config("manifest.corpus.unit must look like 'rc-robot/<unit>'");
        }
        String unit = normalizePath(unitNode.asText());
        if (unit.isEmpty() || unit.contains("..")) {
            throw AnalysisException.config("manifest.corpus.unit is not a safe relative path");
        }
        String prefix = unit + "/";
        JsonNode documentsNode = payload.get("documents");
        if (documentsNode == null || !documentsNode.isArray() || documentsNode.isEmpty()) {
            throw AnalysisException.config("manifest.documents must be a non-empty list");
        }

        Path root = absolute.getParent() == null ? Path.of(".") : absolute.getParent();
        List<String> warnings = new ArrayList<>();
        LinkedHashMap<String, Document> documents = new LinkedHashMap<>();
        LinkedHashSet<String> declared = new LinkedHashSet<>();
        String manifestSha;
        try {
            manifestSha = Sha256.ofFile(absolute);
        } catch (IOException e) {
            throw AnalysisException.config("cannot hash manifest " + manifestPath + ": " + e.getMessage(), e);
        }

        for (int index = 0; index < documentsNode.size(); index++) {
            JsonNode entry = documentsNode.get(index);
            String label = "manifest.documents[" + index + "]";
            if (!entry.isObject()) {
                throw AnalysisException.config(label + " must be an object");
            }
            String full = entry.path("path").asText(null);
            if (full == null || full.isBlank()) {
                throw AnalysisException.config(label + ": path must be a non-empty string");
            }
            String normalized = normalizePath(full);
            if (!normalized.startsWith(prefix)) {
                throw AnalysisException.config(
                        label + ": path " + normalized + " is outside the corpus unit " + prefix);
            }
            String rel = normalized.substring(prefix.length());
            try {
                PathSafety.requireRelativePosix(rel, label + ".path");
            } catch (IllegalArgumentException e) {
                throw AnalysisException.config(label + ": " + e.getMessage(), e);
            }
            if (declared.contains(rel)) {
                throw AnalysisException.config(label + ": duplicate document " + rel);
            }
            declared.add(rel);

            String sourceType = inferSourceType(rel);
            JsonNode sourceNode = entry.get("source_type");
            if (sourceNode == null || sourceNode.isNull()) {
                sourceNode = entry.get("source");
            }
            if (sourceNode != null && sourceNode.isTextual() && !sourceNode.asText().isBlank()) {
                String value = sourceNode.asText();
                if (!SOURCE_TYPES.contains(value)) {
                    throw AnalysisException.config(label + ".source_type must be one of " + SOURCE_TYPES);
                }
                sourceType = value;
            }
            String title = entry.path("title").asText("");
            if (title.isBlank()) {
                title = titleFromPath(rel);
            }
            String format = entry.path("format").asText("");
            if (format.isBlank()) {
                format = inferFormat(rel);
            }
            Integer declaredChars = entry.has("chars") && entry.get("chars").canConvertToInt()
                    && !entry.get("chars").isBoolean() ? entry.get("chars").asInt() : null;
            Integer pages = entry.has("pages") && entry.get("pages").canConvertToInt()
                    && !entry.get("pages").isBoolean() ? entry.get("pages").asInt() : null;

            Path actual = root.resolve(full).normalize();
            if (!Files.isRegularFile(actual)) {
                actual = root.resolve(rel).normalize();
            }
            if (!Files.isRegularFile(actual)) {
                warnings.add("manifest document is missing on disk: " + full);
                continue;
            }
            String text;
            try {
                text = CodePoints.readUtf8(actual);
            } catch (IOException e) {
                warnings.add(full + ": not valid UTF-8; skipped");
                continue;
            }
            Document document = new Document(full, rel, actual, text, format, sourceType,
                    title, declaredChars, pages);
            documents.put(rel, document);
        }

        List<Document> sorted = new ArrayList<>(documents.values());
        sorted.sort(Comparator.comparing(Document::manifestPath));
        LinkedHashMap<String, Document> ordered = new LinkedHashMap<>();
        for (Document document : sorted) {
            ordered.put(document.reportPath(), document);
        }
        return new CorpusModel(root, payload, unit, ordered, declared, warnings, manifestSha);
    }

    /**
     * Загружает corpus-каталог: manifest.json, если он есть, иначе обычное
     * дерево (fallback как в Python compare).
     */
    public static CorpusModel load(Path corpusDir) {
        Path absolute = corpusDir.toAbsolutePath().normalize();
        if (!Files.isDirectory(absolute)) {
            throw AnalysisException.config("corpus directory not found: " + corpusDir);
        }
        Path manifestPath = absolute.resolve("manifest.json");
        if (Files.isRegularFile(manifestPath)) {
            return fromManifest(manifestPath);
        }
        List<String> warnings = new ArrayList<>();
        warnings.add("manifest.json not found; using a plain directory scan");
        LinkedHashMap<String, Document> documents = new LinkedHashMap<>();
        List<Path> files;
        try (Stream<Path> walk = Files.walk(absolute)) {
            files = walk.filter(Files::isRegularFile)
                    .filter(path -> !hasExcludedSegment(absolute.relativize(path)))
                    .filter(path -> {
                        String lower = path.getFileName().toString().toLowerCase(Locale.ROOT);
                        return lower.endsWith(".md") || lower.endsWith(".java") || lower.endsWith(".bpmn")
                                || lower.endsWith(".puml") || lower.endsWith(".mmd") || lower.endsWith(".txt");
                    })
                    .sorted(Comparator.comparing(path -> absolute.relativize(path).toString()))
                    .toList();
        } catch (IOException e) {
            throw AnalysisException.config("cannot scan corpus " + corpusDir + ": " + e.getMessage(), e);
        }
        for (Path file : files) {
            String rel = absolute.relativize(file).toString().replace('\\', '/');
            String text;
            try {
                text = CodePoints.readUtf8(file);
            } catch (IOException e) {
                warnings.add(rel + ": not valid UTF-8; skipped");
                continue;
            }
            documents.put(rel, new Document(rel, rel, file, text, inferFormat(rel),
                    inferSourceType(rel), titleFromPath(rel), null, null));
        }
        LinkedHashSet<String> declared = new LinkedHashSet<>(documents.keySet());
        return new CorpusModel(absolute, null, null, documents, declared, warnings, null);
    }

    private static boolean hasExcludedSegment(Path relative) {
        for (Path part : relative) {
            String value = part.toString();
            if (value.equals(".git") || value.equals("__pycache__") || value.equals("raw")) {
                return true;
            }
        }
        return false;
    }

    public Path root() {
        return root;
    }

    public JsonNode manifest() {
        return manifest;
    }

    public String unit() {
        return unit;
    }

    public String unitName() {
        return unitName;
    }

    public String prefix() {
        return prefix;
    }

    public List<Document> documents() {
        return List.copyOf(documents.values());
    }

    public Set<String> declaredPaths() {
        return Set.copyOf(declaredPaths);
    }

    public List<String> warnings() {
        return List.copyOf(warnings);
    }

    public String manifestSha256() {
        return manifestSha256;
    }

    public Document document(String reportPath) {
        return documents.get(reportPath);
    }

    public String source(String reportPath) {
        Document document = documents.get(reportPath);
        if (document == null) {
            throw AnalysisException.config("cannot read corpus document " + reportPath);
        }
        return document.text();
    }

    public int totalCharsCodePoints() {
        int total = 0;
        for (Document document : documents.values()) {
            total += document.charsCodePoints();
        }
        return total;
    }

    public int totalCharsUtf16() {
        int total = 0;
        for (Document document : documents.values()) {
            total += document.charsUtf16();
        }
        return total;
    }

    /** manifest totals.chars (без PDF page markers); null, если посчитать нельзя. */
    public Integer manifestChars() {
        if (manifest != null) {
            JsonNode totals = manifest.get("totals");
            if (totals != null && totals.isObject() && totals.get("chars") != null
                    && totals.get("chars").canConvertToInt() && !totals.get("chars").isBoolean()) {
                return totals.get("chars").asInt();
            }
        }
        int sum = 0;
        int declared = 0;
        for (Document document : documents.values()) {
            if (document.declaredChars() == null) {
                continue;
            }
            declared++;
            sum += document.declaredChars();
        }
        if (declared > 0 && declared == documents.size()) {
            return sum;
        }
        return null;
    }

    public int pageMarkerChars() {
        int total = 0;
        for (Document document : documents.values()) {
            Matcher matcher = PAGE_MARKER.matcher(document.text());
            while (matcher.find()) {
                total += CodePoints.length(matcher.group());
            }
        }
        return total;
    }

    public int pageMarkerCount() {
        int total = 0;
        for (Document document : documents.values()) {
            Matcher matcher = PAGE_MARKER.matcher(document.text());
            while (matcher.find()) {
                total++;
            }
        }
        return total;
    }

    /** Сопоставление пути чанка с документом: exact, unit-relative, suffix, ambiguous, unresolved. */
    public Resolution resolve(List<String> candidates) {
        Map<String, List<Document>> byPath = new LinkedHashMap<>();
        for (Document document : documents.values()) {
            List<String> keys = new ArrayList<>();
            keys.add(normalizePath(document.manifestPath()));
            String report = normalizePath(document.reportPath());
            if (!keys.contains(report)) {
                keys.add(report);
            }
            for (String key : keys) {
                byPath.computeIfAbsent(key, ignored -> new ArrayList<>()).add(document);
            }
        }
        List<String> normalized = new ArrayList<>();
        for (String candidate : candidates) {
            if (candidate == null || candidate.isBlank()) {
                continue;
            }
            String value = normalizePath(candidate);
            if (value.isEmpty()) {
                continue;
            }
            Path raw = Path.of(candidate);
            if (raw.isAbsolute()) {
                try {
                    Path relative = root.toAbsolutePath().normalize().relativize(raw.toAbsolutePath().normalize());
                    value = normalizePath(relative.toString());
                } catch (IllegalArgumentException ignored) {
                    // оставляем как есть
                }
            }
            normalized.add(value);
        }
        for (String value : normalized) {
            List<Document> matches = byPath.get(value);
            if (matches != null && matches.size() == 1) {
                return new Resolution(matches.get(0), "exact", List.of());
            }
            if (unit != null && value.startsWith(unit + "/")) {
                String stripped = value.substring(unit.length() + 1);
                List<Document> unitMatches = byPath.get(stripped);
                if (unitMatches != null && unitMatches.size() == 1) {
                    return new Resolution(unitMatches.get(0), "unit-relative", List.of());
                }
            }
        }
        for (String value : normalized) {
            List<Document> matches = new ArrayList<>();
            for (Document document : documents.values()) {
                String docPath = normalizePath(document.manifestPath());
                String report = normalizePath(document.reportPath());
                if (docPath.equals(value) || report.equals(value)
                        || docPath.endsWith("/" + value) || report.endsWith("/" + value)) {
                    if (!matches.contains(document)) {
                        matches.add(document);
                    }
                }
            }
            if (matches.size() == 1) {
                return new Resolution(matches.get(0), "suffix", List.of());
            }
            if (matches.size() > 1) {
                return new Resolution(null, "ambiguous", matches);
            }
        }
        return new Resolution(null, "unresolved", List.of());
    }

    /** POSIX-нормализация пути (как norm_path в Python compare). */
    public static String normalizePath(String value) {
        if (value == null) {
            return "";
        }
        String normalized = value.replace('\\', '/');
        while (normalized.startsWith("./")) {
            normalized = normalized.substring(2);
        }
        normalized = normalized.replaceAll("/+", "/");
        if (normalized.startsWith("/") && !normalized.startsWith("//")) {
            normalized = normalized.substring(1);
        }
        List<String> parts = new ArrayList<>();
        for (String part : normalized.split("/")) {
            if (part.isEmpty() || part.equals(".")) {
                continue;
            }
            if (part.equals("..")) {
                if (!parts.isEmpty()) {
                    parts.remove(parts.size() - 1);
                }
                continue;
            }
            parts.add(part);
        }
        return String.join("/", parts);
    }

    public static String inferFormat(String path) {
        String lower = path.toLowerCase(Locale.ROOT);
        if (lower.endsWith(".java")) {
            return "java";
        }
        if (lower.endsWith(".bpmn")) {
            return "bpmn";
        }
        if (lower.endsWith(".pdf")) {
            return "pdf";
        }
        if (lower.endsWith(".puml")) {
            return "puml";
        }
        if (lower.endsWith(".mmd")) {
            return "mmd";
        }
        return "markdown";
    }

    public static String inferSourceType(String path) {
        String lower = path.toLowerCase(Locale.ROOT);
        if (lower.endsWith(".java") || lower.endsWith(".bpmn")) {
            return "code";
        }
        String name = path.contains("/") ? path.substring(path.lastIndexOf('/') + 1) : path;
        if (name.equalsIgnoreCase("readme.md")) {
            return "readme";
        }
        return "article";
    }

    public static String titleFromPath(String path) {
        String name = path.contains("/") ? path.substring(path.lastIndexOf('/') + 1) : path;
        int dot = name.lastIndexOf('.');
        String stem = dot > 0 ? name.substring(0, dot) : name;
        String[] words = stem.replace('-', ' ').replace('_', ' ').trim().split("\\s+");
        StringBuilder title = new StringBuilder();
        for (String word : words) {
            if (word.isEmpty()) {
                continue;
            }
            if (!title.isEmpty()) {
                title.append(' ');
            }
            title.append(word.substring(0, 1).toUpperCase(Locale.ROOT)).append(word.substring(1));
        }
        return title.isEmpty() ? name : title.toString();
    }

    /** Отсортированное множество unit-relative путей всех документов манифеста. */
    public Set<String> sortedDeclaredPaths() {
        return new TreeSet<>(declaredPaths);
    }
}
