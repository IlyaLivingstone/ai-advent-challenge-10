package com.ilyalivingstone.aiadvent.day21;

import com.ilyalivingstone.aiadvent.day21.corpus.GlobPattern;
import org.junit.jupiter.api.Test;

import java.util.List;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNull;

class GlobPatternTest {

    @Test
    void matchesPythonCompatiblePatterns() {
        assertEquals("target/**", GlobPattern.matchesAny("target/generated.txt", List.of("target/**")));
        assertEquals("src/test/**", GlobPattern.matchesAny("src/test/java/A.java", List.of("src/test/**")));
        assertEquals(".env*", GlobPattern.matchesAny(".env.local", List.of(".env*")));
        assertEquals("**/*.pem", GlobPattern.matchesAny("files/certs/client.pem", List.of("**/*.pem")));
        assertEquals("**/*.pem", GlobPattern.matchesAny("client.pem", List.of("**/*.pem")));
        assertNull(GlobPattern.matchesAny("docs/article.md", List.of("target/**", "**/*.pem")));
        assertNull(GlobPattern.matchesAny("src/main/java/A.java", List.of("target/**")));
    }
}
