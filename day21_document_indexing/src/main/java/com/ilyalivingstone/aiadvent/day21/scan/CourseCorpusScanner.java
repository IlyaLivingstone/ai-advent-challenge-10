package com.ilyalivingstone.aiadvent.day21.scan;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.ilyalivingstone.aiadvent.day21.io.PathSafety;

import java.io.IOException;
import java.nio.file.FileVisitResult;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.SimpleFileVisitor;
import java.nio.file.attribute.BasicFileAttributes;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.Locale;

/**
 * Generic-сканер учебного корпуса. В отличие от A3Lab-каталога не требует
 * раскладки {@code rc-robot/}, git-репозитория или фиктивных repo-полей:
 * единица сканирования — либо обычное дерево ({@link #scanTree(Path)}),
 * либо каталог, описанный {@code manifest.json} ({@link #scanManifest(Path)}).
 */
public final class CourseCorpusScanner {

    private static final ObjectMapper MAPPER = new ObjectMapper();
    private static final List<String> DEFAULT_TREE_EXCLUDES = List.of(
            "target/**",
            "src/test/**",
            "src/it/**",
            "src/main/resources/**",
            "files/**",
            "**/node_modules/**",
            ".env*",
            "**/*.pem",
            "**/*.key",
            "**/*.p12");

    private CourseCorpusScanner() {
    }

    /** Тип файла в терминах JSONL: code или doc. */
    public enum Type {
        CODE, DOC
    }

    /**
     * Файл корпуса.
     *
     * @param path      путь относительно корня единицы сканирования (POSIX)
     * @param sourceType readme|article|pdf|code
     * @param format    markdown|java|bpmn|puml|mmd|pdf
     * @param title     заголовок документа (из manifest или file stem)
     */
    public record ScannedFile(
            Path absolute,
            String path,
            Type type,
            String sourceType,
            String format,
            String title) {

        public boolean isCode() {
            return type == Type.CODE;
        }
    }

    /** Результат скана: корень, имя единицы, отсортированные файлы, предупреждения. */
    public record Result(Path root, String unit, List<ScannedFile> files, List<String> warnings) {

        public List<ScannedFile> codeFiles() {
            return files.stream().filter(ScannedFile::isCode).toList();
        }

        public List<ScannedFile> docFiles() {
            return files.stream().filter(file -> !file.isCode()).toList();
        }
    }

    /** Скан обычного дерева: правила {@link FileFilters} и никаких VCS-полей. */
    public static Result scanTree(Path root) throws IOException {
        Path normalizedRoot = root.toAbsolutePath().normalize();
        if (!Files.isDirectory(normalizedRoot)) {
            throw new IOException("corpus root is not a directory: " + normalizedRoot);
        }
        List<ScannedFile> files = new ArrayList<>();
        List<String> warnings = new ArrayList<>();
        Files.walkFileTree(normalizedRoot, new SimpleFileVisitor<>() {
            @Override
            public FileVisitResult preVisitDirectory(Path dir, BasicFileAttributes attrs) {
                if (!dir.equals(normalizedRoot)
                        && FileFilters.isExcludedDirectory(dir.getFileName().toString())) {
                    return FileVisitResult.SKIP_SUBTREE;
                }
                return FileVisitResult.CONTINUE;
            }

            @Override
            public FileVisitResult visitFile(Path file, BasicFileAttributes attrs) {
                if (!attrs.isRegularFile()) {
                    return FileVisitResult.CONTINUE;
                }
                Path relative = normalizedRoot.relativize(file);
                if (FileFilters.isExcluded(relative)) {
                    return FileVisitResult.CONTINUE;
                }
                String rel = relative.toString().replace('\\', '/');
                if (com.ilyalivingstone.aiadvent.day21.corpus.GlobPattern.matchesAny(
                        rel, DEFAULT_TREE_EXCLUDES) != null) {
                    return FileVisitResult.CONTINUE;
                }
                ScannedFile scanned = classify(file, rel, null);
                if (scanned != null) {
                    files.add(scanned);
                }
                return FileVisitResult.CONTINUE;
            }

            @Override
            public FileVisitResult visitFileFailed(Path file, IOException exc) {
                warnings.add("cannot read " + file + ": " + exc.getMessage());
                return FileVisitResult.CONTINUE;
            }
        });
        files.sort(Comparator.comparing(ScannedFile::path));
        String unit = normalizedRoot.getFileName() == null
                ? "corpus" : normalizedRoot.getFileName().toString();
        return new Result(normalizedRoot, unit, List.copyOf(files), List.copyOf(warnings));
    }

    /**
     * Скан по манифесту: документы берутся ровно из {@code manifest.documents},
     * путь в JSONL — относительно {@code manifest.corpus.unit}. Никаких
     * git init и дополнительных файлов из дерева не появляется.
     */
    public static Result scanManifest(Path manifestPath) throws IOException {
        Path normalizedManifest = manifestPath.toAbsolutePath().normalize();
        if (!Files.isRegularFile(normalizedManifest)) {
            throw new IOException("manifest is not a file: " + normalizedManifest);
        }
        JsonNode manifest;
        try {
            manifest = MAPPER.readTree(Files.readString(normalizedManifest));
        } catch (IOException e) {
            throw new IOException("manifest is not valid JSON: " + normalizedManifest + ": " + e.getMessage(), e);
        }
        if (!manifest.isObject() || manifest.path("schema_version").asInt(-1) != 1) {
            throw new IOException("manifest has unsupported schema_version: " + normalizedManifest);
        }
        JsonNode corpus = manifest.path("corpus");
        String unit = corpus.path("unit").asText(null);
        if (unit == null) {
            throw new IOException("manifest.corpus.unit is missing");
        }
        PathSafety.requireRelativePosix(unit, "manifest.corpus.unit");
        Path root = normalizedManifest.getParent();
        if (root == null) {
            throw new IOException("manifest has no parent directory: " + normalizedManifest);
        }
        String prefix = unit.endsWith("/") ? unit : unit + "/";
        List<ScannedFile> files = new ArrayList<>();
        JsonNode documents = manifest.path("documents");
        if (!documents.isArray() || documents.isEmpty()) {
            throw new IOException("manifest.documents must be a non-empty array");
        }
        for (JsonNode document : documents) {
            String path = document.path("path").asText(null);
            if (path == null) {
                throw new IOException("manifest document without path");
            }
            if (!path.startsWith(prefix)) {
                throw new IOException("manifest document is outside corpus unit " + prefix + ": " + path);
            }
            String relative = path.substring(prefix.length());
            PathSafety.requireRelativePosix(relative, "manifest.document.path");
            Path absolute = PathSafety.resolveInside(root, path, "manifest.document.path");
            if (!Files.isRegularFile(absolute)) {
                throw new IOException("manifest document is missing: " + path);
            }
            String sourceType = document.path("source_type").asText(null);
            String format = document.path("format").asText(null);
            String title = document.path("title").asText(null);
            ScannedFile scanned = classify(absolute, relative, new DocumentMeta(sourceType, format, title));
            if (scanned == null) {
                throw new IOException("manifest document has unsupported format: " + path + " (" + format + ")");
            }
            files.add(scanned);
        }
        files.sort(Comparator.comparing(ScannedFile::path));
        return new Result(root, unit, List.copyOf(files), List.of());
    }

    /** Автоопределение: manifest.json — манифест, иначе обычное дерево. */
    public static Result scan(Path rootOrManifest) throws IOException {
        if (Files.isDirectory(rootOrManifest)) {
            Path manifest = rootOrManifest.resolve("manifest.json");
            if (Files.isRegularFile(manifest)) {
                return scanManifest(manifest);
            }
            return scanTree(rootOrManifest);
        }
        return scanManifest(rootOrManifest);
    }

    private static ScannedFile classify(Path absolute, String relative, DocumentMeta meta) {
        String lower = relative.toLowerCase(Locale.ROOT);
        if (lower.endsWith(".java")) {
            return new ScannedFile(absolute, relative, Type.CODE, "code", "java",
                    meta == null ? stem(relative) : meta.title());
        }
        Path rel = Path.of(relative);
        if (FileFilters.isBpmnProcess(rel)) {
            return new ScannedFile(absolute, relative, Type.DOC, "code", "bpmn",
                    meta == null ? stem(relative) : meta.title());
        }
        if (FileFilters.isDiagram(rel)) {
            String format = lower.endsWith(".puml") ? "puml" : "mmd";
            return new ScannedFile(absolute, relative, Type.DOC, "article", format,
                    meta == null ? stem(relative) : meta.title());
        }
        if (FileFilters.isDocFile(rel, true)) {
            String sourceType;
            if (meta != null) {
                sourceType = meta.sourceType();
                if (!com.ilyalivingstone.aiadvent.day21.model.Chunk.SOURCE_TYPES.contains(sourceType)) {
                    sourceType = "article";
                }
            } else {
                sourceType = relative.equalsIgnoreCase("README.md") ? "readme" : "article";
            }
            return new ScannedFile(absolute, relative, Type.DOC, sourceType, "markdown",
                    meta == null ? stem(relative) : meta.title());
        }
        return null;
    }

    private static String stem(String relative) {
        String name = relative.contains("/")
                ? relative.substring(relative.lastIndexOf('/') + 1) : relative;
        int dot = name.lastIndexOf('.');
        return dot > 0 ? name.substring(0, dot) : name;
    }

    private record DocumentMeta(String sourceType, String format, String title) {
    }
}
