package com.ilyalivingstone.aiadvent.day21;

import com.ilyalivingstone.aiadvent.day21.chunk.ChunkCommand;
import com.ilyalivingstone.aiadvent.day21.corpus.CorpusConfig;
import com.ilyalivingstone.aiadvent.day21.corpus.CorpusConfigLoader;
import com.ilyalivingstone.aiadvent.day21.corpus.CorpusIngestor;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

class CommandSkeletonTest {

    private static final Path FIXTURE = Path.of("testdata", "synthetic");
    private static final Path SERVICE = FIXTURE.resolve("service");
    private static final Path RC_ROBOT = FIXTURE.resolve("rc_robot");
    private static final Path CONFIG = FIXTURE.resolve("config").resolve("corpus.synthetic.json");

    @TempDir
    Path tmp;

    @Test
    void cliHelpAndUnknownCommand() {
        assertEquals(0, Day21Cli.run(new String[]{"--help"}));
        assertEquals(0, Day21Cli.run(new String[]{"ingest", "--help"}));
        assertEquals(2, Day21Cli.run(new String[]{"no-such-command"}));
        // index-команды реализованы в t2 и возвращают 0 на --help
        assertEquals(0, Day21Cli.run(new String[]{"index", "--help"}));
        assertEquals(0, Day21Cli.run(new String[]{"export-vectors", "--help"}));
        assertEquals(0, Day21Cli.run(new String[]{"verify-index", "--help"}));
    }

    @Test
    void chunkStructuredCliWritesJsonl() throws Exception {
        Path corpus = tmp.resolve("corpus");
        CorpusConfig config = CorpusConfigLoader.load(CONFIG);
        CorpusIngestor.Options options = new CorpusIngestor.Options(
                Path.of("").toAbsolutePath(), CONFIG, SERVICE, RC_ROBOT, corpus,
                true, true, false, false, message -> { });
        new CorpusIngestor(config, options).run();

        Path out = tmp.resolve("s1-raw.jsonl");
        int code = new ChunkCommand().run(new String[]{
                "--manifest", corpus.resolve("manifest.json").toString(),
                "--out", out.toString()});
        assertEquals(0, code);
        List<String> lines = Files.readAllLines(out);
        assertFalse(lines.isEmpty());
        for (String line : lines) {
            assertTrue(line.startsWith("{") && line.endsWith("}"));
            assertTrue(line.contains("\"strategy\":\"structured\""));
            assertTrue(line.contains("\"chunk_id\":"));
            assertFalse(line.contains("\"repo\":"));
        }
    }
}
