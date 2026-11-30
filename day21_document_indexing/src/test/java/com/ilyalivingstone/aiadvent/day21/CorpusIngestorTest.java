package com.ilyalivingstone.aiadvent.day21;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.ilyalivingstone.aiadvent.day21.corpus.CorpusConfig;
import com.ilyalivingstone.aiadvent.day21.corpus.CorpusConfigLoader;
import com.ilyalivingstone.aiadvent.day21.corpus.CorpusIngestException;
import com.ilyalivingstone.aiadvent.day21.corpus.CorpusIngestor;
import com.ilyalivingstone.aiadvent.day21.corpus.ManifestWriter;
import com.ilyalivingstone.aiadvent.day21.corpus.TextNormalizer;
import com.ilyalivingstone.aiadvent.day21.io.Sha256;
import com.ilyalivingstone.aiadvent.day21.io.TextLines;
import com.ilyalivingstone.aiadvent.day21.model.CorpusManifest;
import com.ilyalivingstone.aiadvent.day21.model.CorpusManifest.DocumentEntry;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Comparator;
import java.util.List;
import java.util.Map;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.function.Consumer;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

class CorpusIngestorTest {

    private static final Path FIXTURE = Path.of("testdata", "synthetic");
    private static final Path SERVICE = FIXTURE.resolve("service");
    private static final Path RC_ROBOT = FIXTURE.resolve("rc_robot");
    private static final Path CONFIG = FIXTURE.resolve("config").resolve("corpus.synthetic.json");
    private static final Path PDF = FIXTURE.resolve("pdf").resolve("synthetic-sample.pdf");
    private static final ObjectMapper MAPPER = new ObjectMapper();
    private static final AtomicInteger CONFIG_COUNTER = new AtomicInteger();

    @TempDir
    Path tmp;

    @Test
    void ingestBuildsManifestAndArtifacts() throws Exception {
        Path corpus = tmp.resolve("corpus");
        CorpusIngestor.Result result = run(CONFIG, corpus, SERVICE, false, true, false);
        CorpusManifest manifest = result.manifest();

        assertEquals(1, manifest.schemaVersion());
        assertEquals("rc-robot/course-corpus", manifest.corpus().unit());
        assertEquals("disabled", manifest.corpus().gitMarker());
        assertEquals(6, manifest.documents().size());
        assertEquals(6, manifest.totals().documents());
        assertEquals(2, manifest.totals().pages());
        assertTrue(manifest.totals().pagesEquivalent() >= 0.0);
        assertTrue(manifest.bySourceType().keySet().containsAll(List.of("article", "code", "pdf", "readme")));
        assertFalse(Files.exists(result.unitRoot().resolve(".git")));

        for (DocumentEntry document : manifest.documents()) {
            assertFalse(document.path().startsWith("/"));
            assertFalse(document.path().contains(".."));
            Path artifact = corpus.resolve(document.path());
            assertTrue(Files.isRegularFile(artifact), document.path());
            assertEquals(Files.size(artifact), document.bytes());
            assertEquals(Sha256.ofFile(artifact), document.sha256());
            assertEquals(TextLines.countNewlines(Files.readString(artifact)), document.lines());
            assertEquals(round3((double) document.chars() / 1800), document.pagesEquivalent());
            if (document.rawPath() != null) {
                Path raw = corpus.resolve(document.rawPath());
                assertTrue(Files.isRegularFile(raw), document.rawPath());
                if (document.format() != null && !document.format().equals("pdf")) {
                    assertTrue(document.rawPath().endsWith(".raw"));
                }
                assertEquals(Files.size(raw), document.bytesRaw());
                assertEquals(Sha256.ofFile(raw), document.sha256Raw());
            }
        }

        DocumentEntry pdf = document(manifest, "rc-robot/course-corpus/docs/pdf/synthetic-sample.md");
        assertEquals("pdf", pdf.sourceType());
        assertEquals(2, pdf.pages());
        String pdfText = Files.readString(corpus.resolve(pdf.path()));
        assertTrue(pdfText.contains("<!-- page: 1 -->"));
        assertTrue(pdfText.contains("<!-- page: 2 -->"));
        assertEquals(TextNormalizer.contentChars(pdfText), pdf.chars());
        assertTrue(pdf.chars() < pdfText.length());

        DocumentEntry readme = document(manifest, "rc-robot/course-corpus/README.md");
        assertEquals("readme", readme.sourceType());
        assertEquals("generated", readme.normalization());
        assertNull(readme.rawPath());
        assertTrue(Files.readString(corpus.resolve(readme.path())).contains("manifest.json"));
    }

    @Test
    void manifestIsDeterministicAndHasNoAbsolutePathsOrTimestamps() throws Exception {
        Path first = tmp.resolve("corpus-one");
        Path second = tmp.resolve("corpus-two");
        run(CONFIG, first, SERVICE, false, true, false);
        run(CONFIG, second, SERVICE, false, true, false);
        String firstJson = Files.readString(first.resolve("manifest.json"));
        String secondJson = Files.readString(second.resolve("manifest.json"));
        assertEquals(firstJson, secondJson);
        for (DocumentEntry document : ManifestWriter.read(first.resolve("manifest.json")).documents()) {
            assertEquals(Sha256.ofFile(first.resolve(document.path())),
                    Sha256.ofFile(second.resolve(document.path())));
        }
        for (String forbidden : List.of(tmp.toString(), SERVICE.toAbsolutePath().toString(),
                Path.of("").toAbsolutePath().toString())) {
            assertFalse(firstJson.contains(forbidden), forbidden);
        }
        for (String marker : List.of("generated_at", "ingested_at", "timestamp")) {
            assertFalse(firstJson.contains(marker), marker);
        }
    }

    @Test
    void unicodeIsNormalizedAndCountedInCodePoints() throws Exception {
        Path service = tmp.resolve("service-unicode");
        Files.createDirectories(service.resolve("docs"));
        String raw = "# Тест\r\n\r\nи\u0306 😀   \r\n";
        Files.writeString(service.resolve("docs").resolve("unicode.md"), raw);

        Path configPath = tempConfig(root -> {
            root.putArray("documents");
            ObjectNode document = ((ArrayNode) root.get("documents")).addObject();
            document.put("source", "transport");
            document.put("path", "docs/unicode.md");
            document.put("dest", "docs/articles/unicode.md");
            document.put("source_type", "article");
            document.put("format", "markdown");
            document.put("profile", "verbatim");
            document.put("title", "Unicode fixture");
            root.putArray("pdfs");
            root.put("require_source_types", MAPPER.createArrayNode());
            ((ObjectNode) root.get("generated_readme")).put("enabled", false);
        });
        Path corpus = tmp.resolve("corpus-unicode");
        CorpusIngestor.Result result = run(configPath, corpus, service, false, true, false);
        DocumentEntry entry = result.manifest().documents().get(0);
        String artifact = Files.readString(corpus.resolve(entry.path()));
        assertFalse(artifact.contains("\r"));
        assertFalse(artifact.contains("и\u0306"), "NFC must compose и + breve");
        assertTrue(artifact.contains("й"));
        assertTrue(artifact.contains("😀"));
        assertEquals(TextLines.codePointLength(artifact), entry.chars());
        assertEquals(TextLines.countNewlines(artifact), entry.lines());
    }

    @Test
    void secretLikeSourceIsRejectedBeforeWriting() throws Exception {
        Path service = tmp.resolve("service-secret");
        copyTree(SERVICE, service);
        Files.writeString(service.resolve("docs").resolve("leak.md"),
                "-----BEGIN RSA PRIVATE KEY-----\nsynthetic\n-----END RSA PRIVATE KEY-----\n");
        Path configPath = tempConfig(root -> {
            ObjectNode document = ((ArrayNode) root.get("documents")).addObject();
            document.put("source", "transport");
            document.put("path", "docs/leak.md");
            document.put("dest", "docs/articles/leak.md");
            document.put("source_type", "article");
            document.put("format", "markdown");
            document.put("profile", "verbatim");
            document.put("title", "leak");
        });
        CorpusIngestException error = assertThrows(CorpusIngestException.class,
                () -> run(configPath, tmp.resolve("corpus-secret"), service, false, true, false));
        assertTrue(error.getMessage().contains("secret-like"), error.getMessage());
    }

    @Test
    void excludedSelectedFileIsRejected() throws Exception {
        Path configPath = tempConfig(root -> {
            ObjectNode document = ((ArrayNode) root.get("documents")).addObject();
            document.put("source", "transport");
            document.put("path", "target/generated.txt");
            document.put("dest", "docs/articles/generated.md");
            document.put("source_type", "article");
            document.put("format", "markdown");
            document.put("profile", "verbatim");
            document.put("title", "generated");
        });
        CorpusIngestException error = assertThrows(CorpusIngestException.class,
                () -> run(configPath, tmp.resolve("corpus-exclude"), SERVICE, false, true, false));
        assertTrue(error.getMessage().contains("exclude pattern"), error.getMessage());
    }

    @Test
    void missingRequiredSourceTypeFails() throws Exception {
        Path configPath = tempConfig(root -> root.putArray("pdfs"));
        CorpusIngestException error = assertThrows(CorpusIngestException.class,
                () -> run(configPath, tmp.resolve("corpus-types"), SERVICE, false, true, false));
        assertTrue(error.getMessage().contains("required source types"), error.getMessage());
    }

    @Test
    void pageEquivalentMinimumIsReported() throws Exception {
        Path configPath = tempConfig(root -> {
            ObjectNode page = (ObjectNode) root.get("page_equivalent");
            page.put("target_min", 10_000);
            page.put("enforce_min", true);
        });
        Path corpus = tmp.resolve("corpus-min");
        CorpusIngestor.Result result = run(configPath, corpus, SERVICE, false, true, false);
        assertTrue(result.belowMinimum());
        assertTrue(Files.isRegularFile(corpus.resolve("manifest.json")));
        assertTrue(result.logs().stream().anyMatch(line -> line.contains("below the required minimum")),
                result.logs().toString());

        CorpusIngestor.Result tolerated = run(configPath, tmp.resolve("corpus-min-ok"),
                SERVICE, false, true, true);
        assertFalse(tolerated.belowMinimum());
        assertTrue(tolerated.logs().stream().anyMatch(line -> line.contains("below the target minimum")));
    }

    @Test
    void offlineCleanKeepsRawPdfCacheAndRefusesToDeleteWithoutIt() throws Exception {
        String sha = Sha256.ofFile(PDF);
        long bytes = Files.size(PDF);
        Path configPath = tempConfig(root -> {
            ObjectNode pdf = (ObjectNode) ((ArrayNode) root.get("pdfs")).get(0);
            pdf.remove("file");
            pdf.put("download_url", "https://example.invalid/synthetic-sample.pdf");
            pdf.put("sha256_raw", sha);
            pdf.put("bytes_raw", bytes);
        });
        Path corpus = tmp.resolve("corpus-offline");
        Path raw = corpus.resolve("raw").resolve("pdf").resolve("synthetic-sample.pdf");
        Files.createDirectories(raw.getParent());
        Files.copy(PDF, raw);
        Files.writeString(corpus.resolve("stale.txt"), "stale");
        run(configPath, corpus, SERVICE, true, true, false);
        assertTrue(Files.isRegularFile(raw), "raw PDF cache survives --clean");
        assertEquals(sha, Sha256.ofFile(raw));
        assertFalse(Files.exists(corpus.resolve("stale.txt")));

        Path emptyCorpus = tmp.resolve("corpus-no-cache");
        Files.createDirectories(emptyCorpus);
        Files.writeString(emptyCorpus.resolve("keep.txt"), "keep");
        CorpusIngestException error = assertThrows(CorpusIngestException.class,
                () -> run(configPath, emptyCorpus, SERVICE, true, true, false));
        assertTrue(error.getMessage().contains("raw PDF cache"), error.getMessage());
        assertTrue(Files.isRegularFile(emptyCorpus.resolve("keep.txt")),
                "clean must fail before deleting anything");
    }

    private CorpusIngestor.Result run(Path configPath, Path corpus, Path transportRoot,
                                      boolean offline, boolean clean, boolean noMin) {
        CorpusConfig config = CorpusConfigLoader.load(configPath);
        CorpusIngestor.Options options = new CorpusIngestor.Options(
                Path.of("").toAbsolutePath(), configPath, transportRoot, RC_ROBOT, corpus,
                offline, clean, noMin, false, message -> { });
        return new CorpusIngestor(config, options).run();
    }

    private Path tempConfig(Consumer<ObjectNode> mutation) throws IOException {
        JsonNode tree = MAPPER.readTree(Files.readString(CONFIG));
        ObjectNode root = (ObjectNode) tree;
        mutation.accept(root);
        ArrayNode pdfs = (ArrayNode) root.get("pdfs");
        if (pdfs != null) {
            for (JsonNode pdf : pdfs) {
                if (pdf.has("file")) {
                    ((ObjectNode) pdf).put("file", PDF.toAbsolutePath().toString());
                }
            }
        }
        Path path = tmp.resolve("config-" + CONFIG_COUNTER.incrementAndGet() + ".json");
        Files.writeString(path, MAPPER.writeValueAsString(root));
        return path;
    }

    private static DocumentEntry document(CorpusManifest manifest, String path) {
        return manifest.documents().stream().filter(item -> item.path().equals(path))
                .findFirst().orElseThrow(() -> new AssertionError("missing document " + path));
    }

    private static double round3(double value) {
        return java.math.BigDecimal.valueOf(value)
                .setScale(3, java.math.RoundingMode.HALF_EVEN).doubleValue();
    }

    private static void copyTree(Path source, Path target) throws IOException {
        try (var paths = Files.walk(source)) {
            for (Path path : paths.sorted().toList()) {
                Path relative = source.relativize(path);
                Path destination = target.resolve(relative.toString());
                if (Files.isDirectory(path)) {
                    Files.createDirectories(destination);
                } else {
                    Files.createDirectories(destination.getParent());
                    Files.copy(path, destination);
                }
            }
        }
    }
}
