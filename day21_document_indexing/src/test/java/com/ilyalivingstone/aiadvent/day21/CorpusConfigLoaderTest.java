package com.ilyalivingstone.aiadvent.day21;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.ilyalivingstone.aiadvent.day21.corpus.CorpusConfig;
import com.ilyalivingstone.aiadvent.day21.corpus.CorpusConfigException;
import com.ilyalivingstone.aiadvent.day21.corpus.CorpusConfigLoader;
import org.junit.jupiter.api.Test;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

class CorpusConfigLoaderTest {

    private static final ObjectMapper MAPPER = new ObjectMapper();
    private static final Path FIXTURE = Path.of("testdata", "synthetic", "config", "corpus.synthetic.json");

    @Test
    void loadsCurrentConfig() throws Exception {
        CorpusConfig config = CorpusConfigLoader.load(Path.of("config", "corpus.json"));
        assertEquals(1, config.schemaVersion());
        assertEquals(1800, config.pageEquivalent().charsPerPage());
        assertEquals(30, config.pageEquivalent().targetMin());
        assertEquals(List.of(35, 45), config.pageEquivalent().targetRange());
        assertTrue(config.documents().size() >= 8);
        assertEquals(1, config.pdfs().size());
        assertTrue(config.requireSourceTypes().contains("readme"));
        assertTrue(config.sources().containsKey("transport"));
    }

    @Test
    void loadsSyntheticFixtureWithLocalPdf() {
        CorpusConfig config = CorpusConfigLoader.load(FIXTURE);
        assertEquals(4, config.documents().size());
        assertEquals(1, config.pdfs().size());
        assertEquals("../pdf/synthetic-sample.pdf", config.pdfs().get(0).file());
        assertEquals(0, config.pageEquivalent().targetMin());
    }

    @Test
    void rejectsAbsoluteDest() throws Exception {
        JsonNode config = fixtureTree();
        ((ObjectNode) config.get("documents").get(0)).put("dest", "/tmp/evil.md");
        assertThrows(CorpusConfigException.class, () -> CorpusConfigLoader.fromJson(config));
    }

    @Test
    void rejectsDuplicateDest() throws Exception {
        JsonNode config = fixtureTree();
        ObjectNode duplicate = ((ObjectNode) config.get("documents").get(0)).deepCopy();
        duplicate.put("path", "docs/sample-service.md");
        duplicate.put("source", "transport");
        ((com.fasterxml.jackson.databind.node.ArrayNode) config.get("documents")).add(duplicate);
        assertThrows(CorpusConfigException.class, () -> CorpusConfigLoader.fromJson(config));
    }

    @Test
    void rejectsUnknownSourceTypeAndBadCharsPerPage() throws Exception {
        JsonNode config = fixtureTree();
        ((ObjectNode) config.get("documents").get(0)).put("source_type", "webpage");
        assertThrows(CorpusConfigException.class, () -> CorpusConfigLoader.fromJson(config));

        JsonNode second = fixtureTree();
        ((ObjectNode) second.get("page_equivalent")).put("chars_per_page", 0);
        assertThrows(CorpusConfigException.class, () -> CorpusConfigLoader.fromJson(second));
    }

    @Test
    void rejectsMissingPdfLicense() throws Exception {
        JsonNode config = fixtureTree();
        ((ObjectNode) config.get("pdfs").get(0)).remove("license");
        assertThrows(CorpusConfigException.class, () -> CorpusConfigLoader.fromJson(config));
    }

    @Test
    void rejectsReversedTargetRange() throws Exception {
        JsonNode config = fixtureTree();
        ((ObjectNode) config.get("page_equivalent")).putArray("target_range").add(50).add(10);
        assertThrows(CorpusConfigException.class, () -> CorpusConfigLoader.fromJson(config));
    }

    @Test
    void rejectsUnsupportedDerive() throws Exception {
        JsonNode config = fixtureTree();
        ((ObjectNode) config.get("sources").get("rc_robot_docs")).put("derive", "magic");
        assertThrows(CorpusConfigException.class, () -> CorpusConfigLoader.fromJson(config));
    }

    private static JsonNode fixtureTree() throws Exception {
        return MAPPER.readTree(Files.readString(FIXTURE));
    }
}
