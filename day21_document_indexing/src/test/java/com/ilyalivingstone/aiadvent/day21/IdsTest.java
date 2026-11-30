package com.ilyalivingstone.aiadvent.day21;

import com.ilyalivingstone.aiadvent.day21.io.Ids;
import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

class IdsTest {

    @Test
    void chunkIdIsStableAndSixteenHex() {
        String first = Ids.chunkId("course-corpus", "docs/a.md", "doc-section", "A", 1, 3, "text");
        String second = Ids.chunkId("course-corpus", "docs/a.md", "doc-section", "A", 1, 3, "text");
        assertEquals(first, second);
        assertTrue(first.matches("^[0-9a-f]{16}$"));
        assertNotEquals(first, Ids.chunkId("course-corpus", "docs/a.md", "doc-section", "A", 1, 3, "other"));
        assertNotEquals(first, Ids.chunkId("other", "docs/a.md", "doc-section", "A", 1, 3, "text"));
    }
}
