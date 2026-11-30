package com.ilyalivingstone.aiadvent.day21;

import com.ilyalivingstone.aiadvent.day21.corpus.CorpusConfig;
import com.ilyalivingstone.aiadvent.day21.corpus.CorpusConfigLoader;
import com.ilyalivingstone.aiadvent.day21.corpus.CorpusIngestor;
import com.ilyalivingstone.aiadvent.day21.scan.CourseCorpusScanner;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

class CourseCorpusScannerTest {

    private static final Path FIXTURE = Path.of("testdata", "synthetic");
    private static final Path SERVICE = FIXTURE.resolve("service");
    private static final Path CONFIG = FIXTURE.resolve("config").resolve("corpus.synthetic.json");

    @TempDir
    Path tmp;

    @Test
    void scansPlainTreeWithFiltersAndNoRepoFields() throws Exception {
        CourseCorpusScanner.Result result = CourseCorpusScanner.scanTree(SERVICE);
        List<String> paths = result.files().stream().map(CourseCorpusScanner.ScannedFile::path).toList();
        assertTrue(paths.contains("docs/sample-service.md"), paths.toString());
        assertTrue(paths.contains("process/SampleFlow.bpmn"), paths.toString());
        assertTrue(paths.contains("src/main/java/com/example/Sample.java"), paths.toString());
        assertFalse(paths.contains("target/generated.txt"), paths.toString());
        assertFalse(paths.stream().anyMatch(path -> path.startsWith("src/test/")), paths.toString());
        assertFalse(paths.contains("src/main/resources/application.yml"), paths.toString());
        assertEquals("service", result.unit());
        for (CourseCorpusScanner.ScannedFile file : result.files()) {
            assertTrue(file.absolute().isAbsolute());
            assertFalse(file.path().startsWith("/"));
        }
    }

    @Test
    void readsDocumentsFromManifestIncludingGeneratedReadme() throws Exception {
        Path corpus = buildCorpus();
        CourseCorpusScanner.Result result = CourseCorpusScanner.scanManifest(corpus.resolve("manifest.json"));
        assertEquals("rc-robot/course-corpus", result.unit());
        assertEquals(6, result.files().size());
        List<String> paths = result.files().stream().map(CourseCorpusScanner.ScannedFile::path).toList();
        assertEquals(paths.stream().sorted().toList(), paths);
        assertTrue(paths.contains("README.md"));
        assertTrue(paths.contains("docs/pdf/synthetic-sample.md"));
        assertTrue(paths.contains("src/main/java/com/example/Sample.java"));
        CourseCorpusScanner.ScannedFile readme = result.files().stream()
                .filter(file -> file.path().equals("README.md")).findFirst().orElseThrow();
        assertEquals("readme", readme.sourceType());
        assertEquals("markdown", readme.format());
    }

    @Test
    void autoDetectsManifestAndDirectory() throws Exception {
        Path corpus = buildCorpus();
        assertEquals(6, CourseCorpusScanner.scan(corpus).files().size());
        assertEquals(6, CourseCorpusScanner.scan(corpus.resolve("manifest.json")).files().size());
    }

    @Test
    void missingManifestDocumentIsAnError() throws Exception {
        Path corpus = buildCorpus();
        Files.delete(corpus.resolve("rc-robot/course-corpus/docs/articles/sample-service.md"));
        assertThrows(java.io.IOException.class,
                () -> CourseCorpusScanner.scanManifest(corpus.resolve("manifest.json")));
    }

    private Path buildCorpus() {
        Path corpus = tmp.resolve("corpus");
        CorpusConfig config = CorpusConfigLoader.load(CONFIG);
        CorpusIngestor.Options options = new CorpusIngestor.Options(
                Path.of("").toAbsolutePath(), CONFIG, SERVICE, FIXTURE.resolve("rc_robot"), corpus,
                true, true, false, false, message -> { });
        new CorpusIngestor(config, options).run();
        return corpus;
    }
}
