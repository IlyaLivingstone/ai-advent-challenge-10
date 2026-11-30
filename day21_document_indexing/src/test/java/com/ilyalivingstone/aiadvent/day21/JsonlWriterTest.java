package com.ilyalivingstone.aiadvent.day21;

import com.ilyalivingstone.aiadvent.day21.io.JsonlWriter;
import com.ilyalivingstone.aiadvent.day21.model.Chunk;
import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

class JsonlWriterTest {

    @Test
    void serializesChunkAsSingleLineWithEscapesAndDerivedFields() {
        Chunk chunk = new Chunk("0123456789abcdef", "docs/A.md", "doc", "doc-section", "A",
                null, "A", null, 3, 7, "строка с \"кавычкой\"\nи переводом\tтаб",
                "article", "A", "structured", false, null, 10, 42);
        String json = JsonlWriter.toJson(chunk);
        assertEquals(1, json.lines().count());
        assertTrue(json.startsWith("{\"id\":\"0123456789abcdef\""));
        assertTrue(json.contains("\"lines\":\"3-7\""));
        assertTrue(json.contains("\"chars\":" + chunk.chars()));
        assertTrue(json.contains("\"file\":\"docs/A.md\""));
        assertTrue(json.contains("\"chunk_id\":\"0123456789abcdef\""));
        assertTrue(json.contains("\"text\":\"строка с \\\"кавычкой\\\"\\nи переводом\\tтаб\""));
        assertTrue(json.endsWith("}"));
    }

    @Test
    void syntheticChunkOmitsOffsetsAndWritesReason() {
        Chunk chunk = new Chunk("fedcba9876543210", "src/A.java", "code", "class", "A",
                "demo.A", "class A", null, 1, 9, "class A {}",
                "code", "demo.A", "structured", true, "class-summary", null, null);
        String json = JsonlWriter.toJson(chunk);
        assertFalse(json.contains("startChar"));
        assertTrue(json.contains("\"synthetic\":true"));
        assertTrue(json.contains("\"synthetic_reason\":\"class-summary\""));
        assertTrue(json.contains("\"exact_slice\":false"));
    }
}
