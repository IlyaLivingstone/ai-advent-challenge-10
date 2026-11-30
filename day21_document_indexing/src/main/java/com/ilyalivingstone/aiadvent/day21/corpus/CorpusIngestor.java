package com.ilyalivingstone.aiadvent.day21.corpus;

import com.ilyalivingstone.aiadvent.day21.corpus.CorpusConfig.DocumentConfig;
import com.ilyalivingstone.aiadvent.day21.corpus.CorpusConfig.NormalizationConfig;
import com.ilyalivingstone.aiadvent.day21.corpus.CorpusConfig.PdfConfig;
import com.ilyalivingstone.aiadvent.day21.corpus.CorpusConfig.SourceConfig;
import com.ilyalivingstone.aiadvent.day21.io.PathSafety;
import com.ilyalivingstone.aiadvent.day21.io.Sha256;
import com.ilyalivingstone.aiadvent.day21.io.TextLines;
import com.ilyalivingstone.aiadvent.day21.model.CorpusManifest;
import com.ilyalivingstone.aiadvent.day21.model.CorpusManifest.CorpusLayout;
import com.ilyalivingstone.aiadvent.day21.model.CorpusManifest.DocumentEntry;
import com.ilyalivingstone.aiadvent.day21.model.CorpusManifest.PageEquivalentInfo;
import com.ilyalivingstone.aiadvent.day21.model.CorpusManifest.SourceInfo;
import com.ilyalivingstone.aiadvent.day21.model.CorpusManifest.SourceTypeSummary;
import com.ilyalivingstone.aiadvent.day21.model.CorpusManifest.Totals;

import java.io.IOException;
import java.math.BigDecimal;
import java.math.RoundingMode;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.ByteBuffer;
import java.nio.charset.CharacterCodingException;
import java.nio.charset.CodingErrorAction;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardOpenOption;
import java.time.Duration;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import java.util.function.Consumer;

/**
 * Java-замена {@code tools/ingest.py}: читает источники read-only, копирует
 * raw-байты, нормализует текст, извлекает PDF через PDFBox и пишет
 * детерминированный {@code manifest.json}. Никаких git init и A3Lab-раскладки.
 */
public final class CorpusIngestor {

    private static final String README_RAW_SUFFIX = ".raw";

    /** Параметры запуска ingest. */
    public record Options(
            Path projectDir,
            Path configPath,
            Path transportRoot,
            Path rcRobotRoot,
            Path corpusDir,
            boolean offline,
            boolean clean,
            boolean noRequireMin,
            boolean enforceInsideProject,
            Consumer<String> logger) {

        public static Options defaults(Path projectDir, Path configPath) {
            return new Options(projectDir, configPath, null, null, null,
                    false, false, false, true, System.out::println);
        }
    }

    /** Результат ingest: manifest, пути и признак недобора page-equivalent. */
    public record Result(
            CorpusManifest manifest,
            Path manifestPath,
            Path corpusDir,
            Path unitRoot,
            boolean belowMinimum,
            List<String> logs) {
    }

    private record ResolvedSource(String name, SourceConfig config, Path root) {
    }

    private final CorpusConfig config;
    private final Options options;
    private final List<String> logs = new ArrayList<>();
    private Path corpusDir;
    private Path unitRoot;
    private Path rawRoot;

    public CorpusIngestor(CorpusConfig config, Options options) {
        this.config = config;
        this.options = options;
    }

    public Result run() {
        try {
            Path projectDir = options.projectDir().toAbsolutePath().normalize();
            corpusDir = resolveCorpusDir(projectDir);
            if (options.enforceInsideProject() && !PathSafety.isStrictlyInside(corpusDir, projectDir)) {
                throw new CorpusConfigException(
                        "corpus dir must stay inside the project directory: " + corpusDir);
            }
            Map<String, ResolvedSource> sources = resolveSources(projectDir);
            prepareOutput();
            List<DocumentEntry> documents = new ArrayList<>();
            for (DocumentConfig document : config.documents()) {
                documents.add(ingestDocument(document, sources));
            }
            for (PdfConfig pdf : config.pdfs()) {
                documents.add(ingestPdf(pdf));
            }
            if (config.generatedReadme().enabled()) {
                documents.add(ingestReadme(documents, sources));
            }
            String gitMarker = Files.exists(unitRoot.resolve(".git")) ? "existing" : "disabled";
            documents.sort(Comparator.comparing(DocumentEntry::path));

            Set<String> presentTypes = new java.util.HashSet<>();
            for (DocumentEntry document : documents) {
                presentTypes.add(document.sourceType());
            }
            List<String> missing = config.requireSourceTypes().stream()
                    .filter(type -> !presentTypes.contains(type))
                    .sorted()
                    .toList();
            if (!missing.isEmpty()) {
                throw new CorpusIngestException(
                        "corpus has no documents of required source types: " + missing);
            }

            int charsPerPage = config.pageEquivalent().charsPerPage();
            int totalChars = documents.stream().mapToInt(DocumentEntry::chars).sum();
            long totalBytes = documents.stream().mapToLong(DocumentEntry::bytes).sum();
            int totalPages = documents.stream()
                    .map(DocumentEntry::pages)
                    .filter(java.util.Objects::nonNull)
                    .mapToInt(Integer::intValue)
                    .sum();
            double totalPeq = round(charsPerPage == 0 ? 0 : (double) totalChars / charsPerPage, 2);
            Map<String, SourceTypeSummary> bySourceType = new TreeMap<>();
            for (DocumentEntry document : documents) {
                SourceTypeSummary bucket = bySourceType.getOrDefault(
                        document.sourceType(), new SourceTypeSummary(0, 0, 0.0));
                bySourceType.put(document.sourceType(), new SourceTypeSummary(
                        bucket.documents() + 1,
                        bucket.chars() + document.chars(),
                        round(bucket.pagesEquivalent() + document.pagesEquivalent(), 3)));
            }
            Map<String, SourceInfo> sourceInfos = new TreeMap<>();
            for (ResolvedSource source : sources.values()) {
                GitProbe.SourceInfo info = GitProbe.describe(
                        source.config().repo(), source.root(), source.config().kind());
                sourceInfos.put(source.name(),
                        new SourceInfo(info.repo(), info.kind(), info.commitSha(), info.dirty()));
            }
            CorpusManifest manifest = new CorpusManifest(
                    1,
                    ManifestWriter.GENERATOR,
                    new CorpusLayout(config.corpus().unit(), config.corpus().raw(), gitMarker),
                    new PageEquivalentInfo(charsPerPage, config.pageEquivalent().counting(), totalPeq,
                            config.pageEquivalent().targetMin(), config.pageEquivalent().targetRange()),
                    sourceInfos,
                    new Totals(documents.size(), totalChars, totalBytes, totalPages, totalPeq),
                    bySourceType,
                    List.copyOf(documents));
            Path manifestPath = corpusDir.resolve("manifest.json");
            ManifestWriter.write(manifestPath, manifest);
            log(String.format(Locale.ROOT, "[totals] documents=%d chars=%d pdf_pages=%d pages_equivalent=%.2f "
                            + "(chars_per_page=%d, target=%s, min=%d)",
                    documents.size(), totalChars, totalPages, totalPeq, charsPerPage,
                    config.pageEquivalent().targetRange(), config.pageEquivalent().targetMin()));
            for (SourceInfo source : sourceInfos.values()) {
                log(String.format(Locale.ROOT, "[source] %-28s %-14s commit=%s dirty=%s",
                        source.repo(), source.kind(),
                        source.commitSha() == null ? "no-commit" : source.commitSha(), source.dirty()));
            }
            log("[out] " + manifestPath);
            log("[out] " + unitRoot);
            boolean belowMinimum = totalPeq < config.pageEquivalent().targetMin();
            if (belowMinimum) {
                if (config.pageEquivalent().enforceMin() && !options.noRequireMin()) {
                    log(String.format(Locale.ROOT, "[error] page-equivalent %.2f is below the required minimum %d",
                            totalPeq, config.pageEquivalent().targetMin()));
                } else {
                    log(String.format(Locale.ROOT, "[warn] page-equivalent %.2f is below the target minimum %d",
                            totalPeq, config.pageEquivalent().targetMin()));
                }
            } else if (totalPeq < config.pageEquivalent().targetRange().get(0)
                    || totalPeq > config.pageEquivalent().targetRange().get(1)) {
                log(String.format(Locale.ROOT, "[warn] page-equivalent %.2f is outside the target range %s",
                        totalPeq, config.pageEquivalent().targetRange()));
            } else {
                log(String.format(Locale.ROOT, "[target] page-equivalent %.2f is inside the target range %s",
                        totalPeq, config.pageEquivalent().targetRange()));
            }
            return new Result(manifest, manifestPath, corpusDir, unitRoot,
                    belowMinimum && config.pageEquivalent().enforceMin() && !options.noRequireMin(),
                    List.copyOf(logs));
        } catch (CorpusConfigException | CorpusIngestException e) {
            throw e;
        } catch (IOException e) {
            throw new CorpusIngestException("ingest failed: " + e.getMessage(), e);
        }
    }

    private Path resolveCorpusDir(Path projectDir) {
        Path configured = options.corpusDir() != null
                ? options.corpusDir() : Path.of(config.corpus().root());
        Path resolved = configured.isAbsolute() ? configured : projectDir.resolve(configured);
        return resolved.toAbsolutePath().normalize();
    }

    private Map<String, ResolvedSource> resolveSources(Path projectDir) {
        Map<String, ResolvedSource> resolved = new LinkedHashMap<>();
        SourceConfig transportConfig = config.sources().get("transport");
        Path transportRoot = resolveSourceValue("transport", transportConfig, projectDir);
        if (transportRoot == null) {
            throw new CorpusConfigException("transport root is not set: pass --transport-root or set "
                    + (transportConfig.env() == null ? "RC_ROBOT_TRANSPORT_ROOT" : transportConfig.env()));
        }
        requireDirectory(transportRoot, "transport");
        resolved.put("transport", new ResolvedSource("transport", transportConfig, transportRoot));

        Set<String> used = new java.util.HashSet<>();
        for (DocumentConfig document : config.documents()) {
            used.add(document.source());
        }
        for (Map.Entry<String, SourceConfig> entry : config.sources().entrySet()) {
            String name = entry.getKey();
            if (name.equals("transport") || !used.contains(name)) {
                continue;
            }
            SourceConfig source = entry.getValue();
            Path root = resolveSourceValue(name, source, projectDir);
            if (root == null && "transport_parent".equals(source.derive())) {
                root = transportRoot.getParent();
            }
            if (root == null) {
                throw new CorpusConfigException("root for source '" + name + "' is not set: pass "
                        + "--" + name.replace('_', '-') + "-root or set "
                        + (source.env() == null ? name.toUpperCase() + "_ROOT" : source.env()));
            }
            requireDirectory(root, name);
            resolved.put(name, new ResolvedSource(name, source, root));
        }
        for (String required : used) {
            if (!resolved.containsKey(required)) {
                throw new CorpusConfigException("sources used by documents are not resolved: " + required);
            }
        }
        return resolved;
    }

    private Path resolveSourceValue(String name, SourceConfig source, Path projectDir) {
        String value = null;
        if (name.equals("transport") && options.transportRoot() != null) {
            value = options.transportRoot().toString();
        } else if (name.equals("rc_robot_docs") && options.rcRobotRoot() != null) {
            value = options.rcRobotRoot().toString();
        } else if (source.env() != null && System.getenv(source.env()) != null
                && !System.getenv(source.env()).isBlank()) {
            value = System.getenv(source.env());
        } else if (source.defaultValue() != null && !source.defaultValue().isBlank()) {
            value = source.defaultValue();
        }
        if (value == null) {
            return null;
        }
        Path path = Path.of(value);
        return (path.isAbsolute() ? path : projectDir.resolve(path)).toAbsolutePath().normalize();
    }

    private static void requireDirectory(Path root, String name) {
        if (!Files.isDirectory(root)) {
            throw new CorpusConfigException("root for source '" + name + "' is not a directory: " + root);
        }
    }

    private void prepareOutput() throws IOException {
        rawRoot = corpusDir.resolve(config.corpus().raw());
        unitRoot = corpusDir.resolve(config.corpus().unit());
        if (options.clean()) {
            if (options.offline()) {
                List<Path> missing = new ArrayList<>();
                for (PdfConfig pdf : config.pdfs()) {
                    if (pdf.downloadUrl() != null) {
                        Path raw = corpusDir.resolve(config.corpus().raw()).resolve(pdf.raw());
                        if (!Files.isRegularFile(raw)) {
                            missing.add(raw);
                        }
                    }
                }
                if (!missing.isEmpty()) {
                    throw new CorpusIngestException("--offline --clean would delete the raw PDF cache "
                            + "and the cache is incomplete (" + missing + ")");
                }
            }
            if (Files.exists(corpusDir)) {
                log("[clean] " + corpusDir + " (keeping " + config.corpus().raw() + "/ cache)");
                deleteChildrenExcept(corpusDir, rawRoot);
            }
        }
        if (Files.exists(unitRoot)) {
            deleteRecursively(unitRoot);
        }
        Files.createDirectories(unitRoot);
        Files.createDirectories(rawRoot);
    }

    private void deleteChildrenExcept(Path dir, Path keep) throws IOException {
        try (var children = Files.list(dir)) {
            for (Path child : children.sorted().toList()) {
                if (child.toAbsolutePath().normalize().equals(keep.toAbsolutePath().normalize())) {
                    continue;
                }
                deleteRecursively(child);
            }
        }
    }

    private void deleteRecursively(Path path) throws IOException {
        Path normalized = path.toAbsolutePath().normalize();
        if (!normalized.startsWith(corpusDir) || normalized.equals(corpusDir)) {
            throw new CorpusIngestException("refusing to delete outside the corpus dir: " + normalized);
        }
        if (Files.isSymbolicLink(normalized) || !Files.isDirectory(normalized)) {
            Files.deleteIfExists(normalized);
            return;
        }
        try (var children = Files.list(normalized)) {
            for (Path child : children.sorted().toList()) {
                deleteRecursively(child);
            }
        }
        Files.deleteIfExists(normalized);
    }

    private DocumentEntry ingestDocument(DocumentConfig document, Map<String, ResolvedSource> sources)
            throws IOException {
        ResolvedSource source = sources.get(document.source());
        String repoRelative = document.path();
        String excluded = GlobPattern.matchesAny(repoRelative, config.excludePatterns());
        if (excluded != null) {
            throw new CorpusIngestException("selected file '" + repoRelative
                    + "' matches exclude pattern '" + excluded + "'");
        }
        Path sourcePath = PathSafety.resolveInside(source.root(), repoRelative,
                source.config().repo() + "/" + repoRelative);
        if (!Files.isRegularFile(sourcePath)) {
            throw new CorpusConfigException("source file is missing: "
                    + source.config().repo() + "/" + repoRelative);
        }
        byte[] data = Files.readAllBytes(sourcePath);
        String text = decodeUtf8(data, source.config().repo() + "/" + repoRelative);
        List<String> findings = SecretScanner.scan(text);
        if (!findings.isEmpty()) {
            throw new CorpusIngestException("secret-like content detected in "
                    + source.config().repo() + "/" + repoRelative + ": " + String.join(", ", findings));
        }

        String rawRelative = config.corpus().raw() + "/" + source.config().repo() + "/"
                + repoRelative + README_RAW_SUFFIX;
        Path rawPath = PathSafety.resolveInside(corpusDir, rawRelative, "raw_path");
        Files.createDirectories(rawPath.getParent());
        Files.write(rawPath, data);

        String profile = document.profile();
        String normalized = "verbatim".equals(profile)
                ? TextNormalizer.normalizeVerbatim(text, config.normalization())
                : TextNormalizer.normalizeProse(text, config.normalization());
        String destRelative = config.corpus().unit() + "/" + document.dest();
        Path dest = PathSafety.resolveInside(corpusDir, destRelative, "document.dest");
        writeText(dest, normalized);

        Map<String, Object> origin = new LinkedHashMap<>();
        origin.put("kind", "file");
        origin.put("repo", source.config().repo());
        origin.put("path", repoRelative);
        origin.put("vcs", source.config().kind());
        origin.put("commit_sha", GitProbe.describe(source.config().repo(), source.root(),
                source.config().kind()).commitSha());

        DocumentEntry entry = entry(
                destRelative,
                rawRelative,
                document.sourceType(),
                document.format(),
                profile,
                document.title(),
                origin,
                normalized,
                data,
                null,
                config.pageEquivalent().charsPerPage());
        log(String.format(Locale.ROOT, "[doc] %-8s %-8s %7d chars %6.2f peq  %s",
                entry.sourceType(), entry.format(), entry.chars(), entry.pagesEquivalent(), entry.path()));
        return entry;
    }

    private DocumentEntry ingestPdf(PdfConfig pdf) throws IOException {
        String rawRelative = config.corpus().raw() + "/" + pdf.raw();
        Path rawPath = PathSafety.resolveInside(corpusDir, rawRelative, "pdf.raw");
        byte[] data;
        String originKind;
        if (pdf.file() != null) {
            Path sourcePath = Path.of(pdf.file());
            if (!sourcePath.isAbsolute()) {
                sourcePath = options.configPath().toAbsolutePath().getParent().resolve(sourcePath);
            }
            sourcePath = sourcePath.toAbsolutePath().normalize();
            if (!Files.isRegularFile(sourcePath)) {
                throw new CorpusConfigException("PDF fixture is missing: " + sourcePath);
            }
            data = Files.readAllBytes(sourcePath);
            originKind = "file";
        } else if (Files.isRegularFile(rawPath)) {
            data = Files.readAllBytes(rawPath);
            originKind = "url";
            log("[pdf] reuse raw copy " + rawPath);
        } else if (options.offline()) {
            throw new CorpusIngestException("--offline: PDF is missing at " + rawPath
                    + "; run once with network access");
        } else {
            data = downloadPdf(pdf);
            originKind = "url";
        }
        if (pdf.sha256Raw() != null && !pdf.sha256Raw().equals(Sha256.ofBytes(data))) {
            throw new CorpusIngestException("PDF checksum mismatch for " + pdf.originUrl()
                    + ": expected " + pdf.sha256Raw().substring(0, 12) + "…, got "
                    + Sha256.ofBytes(data).substring(0, 12) + "…");
        }
        if (pdf.bytesRaw() != null && pdf.bytesRaw() != data.length) {
            throw new CorpusIngestException("PDF size mismatch for " + pdf.originUrl()
                    + ": expected " + pdf.bytesRaw() + " bytes, got " + data.length);
        }
        Files.createDirectories(rawPath.getParent());
        Files.write(rawPath, data);

        List<String> pages = PdfTextExtractor.extractPages(data);
        if (pages.isEmpty()) {
            throw new CorpusIngestException("PDF " + pdf.originUrl() + " has no pages");
        }
        String markdown = PdfTextExtractor.toMarkdown(pages, config.normalization());
        String destRelative = config.corpus().unit() + "/" + pdf.dest();
        Path dest = PathSafety.resolveInside(corpusDir, destRelative, "pdf.dest");
        writeText(dest, markdown);

        Map<String, Object> origin = new LinkedHashMap<>();
        origin.put("kind", originKind);
        origin.put("url", pdf.originUrl());
        origin.put("download_url", pdf.downloadUrl());
        origin.put("license", pdf.license());
        origin.put("doi", pdf.doi());
        origin.put("retrieved_at", pdf.retrievedAt());

        DocumentEntry entry = entry(destRelative, rawRelative, "pdf", "pdf", "prose", pdf.title(),
                origin, markdown, data, pages.size(), config.pageEquivalent().charsPerPage());
        log(String.format(Locale.ROOT, "[pdf] pages=%d chars=%d peq=%.2f  %s",
                pages.size(), entry.chars(), entry.pagesEquivalent(), entry.path()));
        return entry;
    }

    private byte[] downloadPdf(PdfConfig pdf) {
        try {
            HttpClient client = HttpClient.newBuilder()
                    .followRedirects(HttpClient.Redirect.NORMAL)
                    .connectTimeout(Duration.ofSeconds(20))
                    .build();
            HttpRequest request = HttpRequest.newBuilder(URI.create(pdf.downloadUrl()))
                    .timeout(Duration.ofSeconds(120))
                    .header("User-Agent", "day21-java-ingest/1.0")
                    .GET()
                    .build();
            log("[pdf] GET " + pdf.downloadUrl());
            HttpResponse<byte[]> response = client.send(request, HttpResponse.BodyHandlers.ofByteArray());
            if (response.statusCode() < 200 || response.statusCode() >= 300) {
                throw new CorpusIngestException("cannot download PDF from " + pdf.downloadUrl()
                        + ": HTTP " + response.statusCode());
            }
            log("[pdf] downloaded " + response.body().length + " bytes");
            return response.body();
        } catch (IOException e) {
            throw new CorpusIngestException("cannot download PDF from " + pdf.downloadUrl()
                    + ": " + e.getMessage(), e);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new CorpusIngestException("PDF download interrupted: " + pdf.downloadUrl(), e);
        }
    }

    private DocumentEntry ingestReadme(List<DocumentEntry> documents,
                                       Map<String, ResolvedSource> sources) throws IOException {
        int charsPerPage = config.pageEquivalent().charsPerPage();
        int totalChars = documents.stream().mapToInt(DocumentEntry::chars).sum();
        String text = renderReadme(documents, sources, totalChars, charsPerPage);
        String destRelative = config.corpus().unit() + "/" + config.generatedReadme().dest();
        Path dest = PathSafety.resolveInside(corpusDir, destRelative, "readme.dest");
        writeText(dest, text);
        Map<String, Object> origin = new LinkedHashMap<>();
        origin.put("kind", "generated");
        origin.put("generator", ManifestWriter.GENERATOR);
        DocumentEntry entry = entry(destRelative, null, config.generatedReadme().sourceType(), "markdown",
                "generated", config.generatedReadme().title(), origin, text, null, null, charsPerPage);
        log("[readme] generated " + entry.path() + " (" + entry.chars() + " chars)");
        return entry;
    }

    private DocumentEntry entry(String path, String rawPath, String sourceType, String format,
                                String normalization, String title, Map<String, Object> origin,
                                String text, byte[] rawBytes, Integer pages, int charsPerPage)
            throws IOException {
        Path dest = PathSafety.resolveInside(corpusDir, path, "document.path");
        int chars = "pdf".equals(format) ? TextNormalizer.contentChars(text) : TextLines.codePointLength(text);
        return new DocumentEntry(
                path,
                rawPath,
                sourceType,
                sourceType,
                format,
                normalization,
                title,
                origin,
                Files.size(dest),
                Sha256.ofFile(dest),
                rawBytes == null ? null : Sha256.ofBytes(rawBytes),
                rawBytes == null ? null : (long) rawBytes.length,
                chars,
                TextLines.countNewlines(text),
                pages,
                round(charsPerPage == 0 ? 0 : (double) chars / charsPerPage, 3));
    }

    private String renderReadme(List<DocumentEntry> documents, Map<String, ResolvedSource> sources,
                                int totalChars, int charsPerPage) {
        List<DocumentEntry> sorted = documents.stream()
                .sorted(Comparator.comparing(DocumentEntry::path))
                .toList();
        StringBuilder rows = new StringBuilder();
        int index = 1;
        for (DocumentEntry document : sorted) {
            rows.append(String.format(Locale.ROOT, "| %d | `%s` | %s | %s | %d | %d | %.2f |\n",
                    index++, document.path(), document.sourceType(), document.format(),
                    document.chars(), document.lines(), document.pagesEquivalent()));
        }
        StringBuilder sourceRows = new StringBuilder();
        for (ResolvedSource source : sources.values()) {
            GitProbe.SourceInfo info = GitProbe.describe(
                    source.config().repo(), source.root(), source.config().kind());
            String commit = info.commitSha() == null ? "—" : "`" + info.commitSha() + "`";
            sourceRows.append(String.format(Locale.ROOT, "| `%s` | %s | %s |\n",
                    info.repo(), info.kind(), commit));
        }
        StringBuilder pdfLines = new StringBuilder();
        for (PdfConfig pdf : config.pdfs()) {
            pdfLines.append(String.format(Locale.ROOT, "- %s — [%s](%s), лицензия %s, получен %s, SHA-256 raw `%s`.\n",
                    pdf.title(), pdf.originUrl(), pdf.originUrl(), pdf.license(),
                    pdf.retrievedAt(), pdf.sha256Raw() == null ? "—" : pdf.sha256Raw()));
        }
        if (pdfLines.isEmpty()) {
            pdfLines.append("- (нет)").append('\n');
        }
        double totalPeq = charsPerPage == 0 ? 0 : (double) totalChars / charsPerPage;
        return """
                # %s

                Этот каталог — учебный корпус Дня 21, собранный самодостаточным Java ingest
                (Java 21/Maven, PDFBox 3.0.5) из read-only исходников rc-robot и одного
                публичного PDF. Корпус в Git не коммитится: он содержит текст приватных
                исходников.

                ## Состав

                | # | Путь | Тип | Формат | Символов | Строк | Стр. экв. |
                |---|------|-----|--------|---------:|------:|----------:|
                %s
                **Итого по таблице:** %d документов, %d символов,
                %.2f стр. экв. (этот README в таблицу не входит, но входит в манифест).

                ## Формула page-equivalent

                `pages_equivalent = chars / %d`, где `chars` — длина нормализованного
                текста без строк-маркеров `<!-- page: N -->`. Целевой диапазон — %s стр. экв.,
                обязательный минимум — %d.

                ## Происхождение

                | Источник | Тип | Commit SHA |
                |----------|-----|------------|
                %s
                %s
                - `rc-robot-docs` — каталог документации монорепозитория rc-robot; он не является
                  git-репозиторием, поэтому commit SHA отсутствует.
                - PDF проверяется по SHA-256; при повторном прогоне используется локальная raw-копия,
                  `--offline` запрещает сеть.

                ## Нормализация

                - Unicode NFC, переводы строк LF, обрезка хвостовых пробелов, ровно один
                  завершающий перевод строки.
                - Исходные `.md`, `.java`, `.bpmn` (профиль `verbatim`): сохраняются отступы и
                  пустые строки, чтобы structure-aware chunker видел структуру.
                - PDF (профиль `prose`): неразрывные и тонкие пробелы заменяются обычными,
                  серии пробелов схлопываются, переносы слов вида `informa-\\ntion`
                  склеиваются, пустые строки ограничены.
                - Каждая страница PDF начинается со строки-маркера `<!-- page: N -->`.

                ## Раскладка

                ```
                corpus/
                ├── manifest.json                  # SHA-256, bytes/chars/pages, origin, commit SHA
                ├── raw/                           # байтовые копии исходников (git-ignored)
                └── %s/        # единица сканирования generic Java scanner
                    ├── README.md                  # этот файл
                    ├── docs/articles/*.md
                    ├── docs/pdf/*.md
                    ├── process/*.bpmn
                    └── src/main/java/**
                ```

                Raw-копии получают суффикс `.raw`, чтобы scanner не индексировал их повторно
                как документы. Маркер `.git` не создаётся: generic-сканер не требует VCS,
                commit SHA фиксируется только если источник действительно является git-репозиторием.

                ## Приватность

                Исходные документы и код взяты из приватных репозиториев A3Lab. Корпус,
                raw-копии, чанки и индексы исключены из Git и не публикуются. В манифесте
                нет абсолютных путей — только пути относительно корпуса и origin-пути
                относительно исходных репозиториев.
                """.formatted(
                config.generatedReadme().title(),
                rows,
                sorted.size(),
                totalChars,
                totalPeq,
                charsPerPage,
                config.pageEquivalent().targetRange(),
                config.pageEquivalent().targetMin(),
                sourceRows,
                pdfLines,
                config.corpus().unit());
    }

    private static String decodeUtf8(byte[] data, String label) {
        try {
            var decoder = StandardCharsets.UTF_8.newDecoder()
                    .onMalformedInput(CodingErrorAction.REPORT)
                    .onUnmappableCharacter(CodingErrorAction.REPORT);
            return TextNormalizer.stripBom(decoder.decode(ByteBuffer.wrap(data)).toString());
        } catch (CharacterCodingException e) {
            throw new CorpusIngestException(label + ": not valid UTF-8", e);
        }
    }

    private static void writeText(Path path, String text) throws IOException {
        Files.createDirectories(path.getParent());
        Files.writeString(path, text, StandardCharsets.UTF_8,
                StandardOpenOption.CREATE, StandardOpenOption.TRUNCATE_EXISTING, StandardOpenOption.WRITE);
    }

    private static double round(double value, int scale) {
        return BigDecimal.valueOf(value).setScale(scale, RoundingMode.HALF_EVEN).doubleValue();
    }

    private void log(String message) {
        logs.add(message);
        Consumer<String> logger = options.logger();
        if (logger != null) {
            logger.accept(message);
        }
    }
}
