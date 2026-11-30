package com.ilyalivingstone.aiadvent.day21;

import com.ilyalivingstone.aiadvent.day21.chunk.DiagramChunker;
import com.ilyalivingstone.aiadvent.day21.model.RawChunk;
import org.junit.jupiter.api.Test;

import java.util.List;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

class DiagramChunkerTest {

    private static final List<String> SEQUENCE = List.of(
            "@startuml",
            "title RC Robot — последовательность: RC_F → АБС",
            "autonumber",
            "participant \"rc-robot-transport-srv\" as TR",
            "participant \"rc-robot-core-srv\" as C",
            "group Этап 1 — забор файлов",
            "  TR -> C: передача реестра RC_F",
            "  note right: подробности этапа 1",
            "end",
            "group Этап 2 — входной контроль",
            "  C -> C: VALIDATION",
            "end",
            "group Этап 3 — сценарии",
            "  C -> C: SCENARIO_PROCESSING",
            "end",
            "group Этап 4 — выходной контроль",
            "  C -> C: OUTPUT_CONTROL",
            "end",
            "group Этап 5 — отправка в АБС",
            "  C -> C: SEND",
            "end",
            "@enduml");

    @Test
    void sequenceFileIsIndexedAsReadableTextChunks() {
        List<RawChunk> chunks = new DiagramChunker(120).chunk("sequence-rc-f-to-abs.puml", SEQUENCE);
        assertTrue(chunks.size() > 1);
        assertEquals("sequence", chunks.get(0).symbolKind());
        assertTrue(chunks.get(0).title().contains("sequence-rc-f-to-abs"), chunks.get(0).title());
        assertTrue(chunks.get(0).title().contains("последовательность"), chunks.get(0).title());
        for (int i = 0; i < chunks.size(); i++) {
            RawChunk chunk = chunks.get(i);
            assertEquals("sequence", chunk.symbolKind());
            assertEquals("split", chunk.note());
            assertTrue(chunk.startLine() >= 1);
            assertTrue(chunk.endLine() >= chunk.startLine());
            assertFalse(chunk.text().isBlank());
            String expected = String.join("\n", SEQUENCE.subList(chunk.startLine() - 1, chunk.endLine()));
            assertEquals(expected, chunk.text());
            if (i > 0) {
                assertEquals(chunks.get(i - 1).endLine() + 1, chunk.startLine());
            }
        }
        assertTrue(chunks.stream().anyMatch(c -> "Этап 1 — забор файлов".equals(c.symbol())));
    }

    @Test
    void mermaidDiagramWithoutSequenceIsPlainDiagram() {
        List<String> mermaid = List.of(
                "C4Container",
                "title Контейнеры системы",
                "Container(api, \"API\", \"Java\")",
                "Rel(api, db, \"читает\")");
        List<RawChunk> chunks = new DiagramChunker(3000).chunk("c4-container.mmd", mermaid);
        assertEquals(1, chunks.size());
        assertEquals("diagram", chunks.get(0).symbolKind());
        assertEquals(String.join("\n", mermaid), chunks.get(0).text());
    }

    @Test
    void emptyDiagramDoesNotDisappear() {
        List<RawChunk> chunks = new DiagramChunker(3000).chunk("empty.puml", List.of());
        assertEquals(1, chunks.size());
        assertEquals("", chunks.get(0).text());
        assertTrue(chunks.get(0).endLine() >= 1);
    }
}
