package com.ilyalivingstone.aiadvent.day23;

import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

/** CLI-роутинг без запуска сервера/модели. */
class Day23CliTest {

    @Test
    void noArgumentsAndUnknownCommandAreUsageErrors() {
        assertEquals(2, Day23Cli.run(new String[]{}));
        assertEquals(2, Day23Cli.run(new String[]{"unknown"}));
    }

    @Test
    void helpWorksForCliAndCommands() {
        assertEquals(0, Day23Cli.run(new String[]{"help"}));
        assertEquals(0, Day23Cli.run(new String[]{"serve", "--help"}));
        assertEquals(0, Day23Cli.run(new String[]{"search", "--help"}));
        assertEquals(0, Day23Cli.run(new String[]{"batch", "--help"}));
    }

    @Test
    void searchRejectsMissingIndexDirectory() {
        int code = Day23Cli.run(new String[]{"search", "--query", "fixture", "--index",
                "does-not-exist-index-dir", "--embedder", "hash-256", "--allow-fixture-index"});
        assertEquals(3, code);
    }

    @Test
    void serveRequiresTokenAndIndex() {
        assertEquals(2, Day23Cli.run(new String[]{"serve"}));
        int noIndex = Day23Cli.run(new String[]{"serve", "--token", "0123456789abcdef"});
        assertEquals(2, noIndex);
        int shortToken = Day23Cli.run(new String[]{"serve", "--token", "short",
                "--index", "does-not-exist-index-dir"});
        assertEquals(2, shortToken);
    }

    @Test
    void variantIdsAreCanonical() {
        assertTrue(com.ilyalivingstone.aiadvent.day23.retrieval.Variant.canonical().stream()
                .map(com.ilyalivingstone.aiadvent.day23.retrieval.Variant::id)
                .toList()
                .equals(java.util.List.of("vector", "vector-filter-rerank",
                        "hybrid-bm25", "vector-rewrite")));
    }
}
