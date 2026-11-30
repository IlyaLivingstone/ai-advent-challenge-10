package com.ilyalivingstone.aiadvent.day21;

import com.ilyalivingstone.aiadvent.day21.chunk.StructureAwareChunker;
import com.ilyalivingstone.aiadvent.day21.corpus.CorpusConfig;
import com.ilyalivingstone.aiadvent.day21.corpus.CorpusConfigLoader;
import com.ilyalivingstone.aiadvent.day21.corpus.CorpusIngestor;
import com.ilyalivingstone.aiadvent.day21.io.TextLines;
import com.ilyalivingstone.aiadvent.day21.model.Chunk;
import com.ilyalivingstone.aiadvent.day21.scan.CourseCorpusScanner;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.HashSet;
import java.util.List;
import java.util.Set;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

class StructureAwareChunkerTest {

    private static final Path FIXTURE = Path.of("testdata", "synthetic");
    private static final Path SERVICE = FIXTURE.resolve("service");
    private static final Path RC_ROBOT = FIXTURE.resolve("rc_robot");
    private static final Path CONFIG = FIXTURE.resolve("config").resolve("corpus.synthetic.json");

    @TempDir
    Path tmp;

    @Test
    void chunksTreeWithMetadataExactOffsetsAndDeterministicIds() throws Exception {
        Path unit = tmp.resolve("unit");
        Files.createDirectories(unit.resolve("docs"));
        Files.createDirectories(unit.resolve("process"));
        Files.createDirectories(unit.resolve("src/main/java/demo"));
        String markdown = "# Заголовок\n\nПривет, 😀 мир!\n\n## Раздел\n\nТекст раздела.\n";
        Files.writeString(unit.resolve("docs").resolve("guide.md"), markdown);
        Files.writeString(unit.resolve("process").resolve("Flow.bpmn"), """
                <?xml version="1.0" encoding="UTF-8"?>
                <bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL">
                  <bpmn:process id="Flow" isExecutable="true">
                    <bpmn:startEvent id="Start"/>
                    <bpmn:endEvent id="End"/>
                    <bpmn:sequenceFlow id="F" sourceRef="Start" targetRef="End"/>
                  </bpmn:process>
                </bpmn:definitions>
                """);
        String java = """
                package demo;

                public class A {
                    /** Ping. */
                    public void ping() {
                        System.out.println("pong");
                    }
                }
                """;
        Files.writeString(unit.resolve("src/main/java/demo/A.java"), java);

        CourseCorpusScanner.Result scan = CourseCorpusScanner.scanTree(unit);
        StructureAwareChunker chunker = new StructureAwareChunker();
        List<Chunk> chunks = chunker.chunkAll(scan.unit(), scan.files());
        assertFalse(chunks.isEmpty());

        Set<String> ids = new HashSet<>();
        for (Chunk chunk : chunks) {
            assertTrue(chunk.id().matches("^[0-9a-f]{16}$"), chunk.id());
            assertTrue(ids.add(chunk.id()), "duplicate id " + chunk.id());
            assertEquals("structured", chunk.strategy());
            assertNotNull(chunk.source());
            assertTrue(Chunk.SOURCE_TYPES.contains(chunk.source()));
            assertFalse(chunk.path().startsWith("/"));
            assertNotNull(chunk.section());
        }
        assertEquals(chunks, chunker.chunkAll(scan.unit(), scan.files()), "chunking is deterministic");

        List<Chunk> docs = chunks.stream().filter(chunk -> chunk.path().equals("docs/guide.md")).toList();
        assertTrue(docs.size() >= 2);
        Chunk first = docs.get(0);
        assertEquals("article", first.source());
        assertEquals("doc-section", first.symbolKind());
        assertEquals("Заголовок", first.section());
        assertFalse(first.synthetic());
        assertNotNull(first.startChar());
        assertTrue(sliceByCodePoints(markdown, first.startChar(), first.endChar())
                .startsWith("# Заголовок"));
        assertTrue(first.text().contains("Привет, 😀 мир!"));

        Chunk javaClass = chunks.stream().filter(chunk -> chunk.path().endsWith("A.java")
                && chunk.symbolKind().equals("class")).findFirst().orElseThrow();
        assertTrue(javaClass.synthetic());
        assertEquals("class-summary", javaClass.syntheticReason());
        assertNull(javaClass.startChar());
        assertTrue(javaClass.text().contains("public class A"));
        Chunk javaMethod = chunks.stream().filter(chunk -> "method".equals(chunk.symbolKind())).findFirst().orElseThrow();
        assertFalse(javaMethod.synthetic());
        assertEquals("demo.A#ping()", javaMethod.fqn());
        assertEquals("demo.A#ping()", javaMethod.section());
        assertTrue(javaMethod.text().contains("System.out.println"));

        Chunk bpmn = chunks.stream().filter(chunk -> chunk.path().endsWith("Flow.bpmn")).findFirst().orElseThrow();
        assertEquals("doc", bpmn.type());
        assertEquals("code", bpmn.source());
        assertEquals("process", bpmn.symbolKind());
        assertTrue(bpmn.synthetic());
        assertTrue(bpmn.text().contains("BPMN process Flow"));
    }

    @Test
    void chunksManifestCorpusIncludingPdfAndReadme() throws Exception {
        Path corpus = tmp.resolve("corpus");
        CorpusConfig config = CorpusConfigLoader.load(CONFIG);
        CorpusIngestor.Options options = new CorpusIngestor.Options(
                Path.of("").toAbsolutePath(), CONFIG, SERVICE, RC_ROBOT, corpus,
                true, true, false, false, message -> { });
        new CorpusIngestor(config, options).run();

        CourseCorpusScanner.Result scan = CourseCorpusScanner.scanManifest(corpus.resolve("manifest.json"));
        List<Chunk> chunks = new StructureAwareChunker().chunkAll(scan.unit(), scan.files());
        Set<String> sources = new HashSet<>();
        for (Chunk chunk : chunks) {
            sources.add(chunk.source());
            assertFalse(chunk.path().startsWith("rc-robot/"), chunk.path());
            assertFalse(chunk.path().contains(".."), chunk.path());
        }
        assertTrue(sources.containsAll(Set.of("readme", "article", "pdf", "code")));
        assertTrue(chunks.stream().anyMatch(chunk -> "pdf".equals(chunk.source())
                && chunk.text().contains("<!-- page: 1 -->")));
        assertTrue(chunks.stream().anyMatch(chunk -> "readme".equals(chunk.source())));
    }

    private static String sliceByCodePoints(String text, int start, int end) {
        int startUtf16 = text.offsetByCodePoints(0, start);
        int endUtf16 = text.offsetByCodePoints(0, end);
        return text.substring(startUtf16, endUtf16);
    }
}
