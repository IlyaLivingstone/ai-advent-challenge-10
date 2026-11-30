package com.ilyalivingstone.aiadvent.day21;

import com.ilyalivingstone.aiadvent.day21.chunk.MarkdownChunker;
import com.ilyalivingstone.aiadvent.day21.model.RawChunk;
import org.junit.jupiter.api.Test;

import java.util.List;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

class MarkdownChunkerTest {

    private static final String DOC = """
            # Обзор

            Вводный текст.

            ## Архитектура

            Текст про архитектуру.

            ```bash
            # это не заголовок
            echo hi
            ```

            ### Компоненты

            Список компонентов.

            ## Эксплуатация

            Runbook.
            """;

    @Test
    void splitsByHeadingsAndKeepsHeadingPath() {
        List<RawChunk> chunks = new MarkdownChunker(3000).chunk("overview.md", DOC.lines().toList());
        List<String> titles = chunks.stream().map(RawChunk::title).toList();
        assertEquals(List.of("Обзор", "Обзор > Архитектура", "Обзор > Архитектура > Компоненты",
                "Обзор > Эксплуатация"), titles);
        assertEquals("doc-section", chunks.get(0).symbolKind());
        assertTrue(chunks.get(0).text().contains("Вводный текст."));
        assertTrue(chunks.get(1).text().contains("# это не заголовок"));
        assertTrue(chunks.get(2).text().contains("Список компонентов"));
    }

    @Test
    void lineRangesMatchSource() {
        List<String> lines = DOC.lines().toList();
        List<RawChunk> chunks = new MarkdownChunker(3000).chunk("overview.md", lines);
        for (RawChunk chunk : chunks) {
            String expected = String.join("\n", lines.subList(chunk.startLine() - 1, chunk.endLine()));
            assertEquals(expected, chunk.text());
        }
        assertEquals(1, chunks.get(0).startLine());
        assertEquals(3, chunks.get(0).endLine());
        assertEquals(5, chunks.get(1).startLine());
    }

    @Test
    void longSectionIsSplitByParagraphs() {
        StringBuilder doc = new StringBuilder("## Раздел\n\n");
        for (int i = 0; i < 40; i++) {
            doc.append("Абзац номер ").append(i)
                    .append(" с достаточно длинным текстом, чтобы превысить лимит чанка.\n\n");
        }
        List<RawChunk> chunks = new MarkdownChunker(500).chunk("long.md", doc.toString().lines().toList());
        assertTrue(chunks.size() > 1);
        for (RawChunk chunk : chunks) {
            assertTrue(chunk.text().length() <= 700, "чанк незначительно превышает лимит");
            assertTrue(chunk.title().contains("[часть "));
            assertTrue(chunk.text().contains("Абзац номер"));
        }
    }

    @Test
    void emptyDocumentProducesNoChunks() {
        assertTrue(new MarkdownChunker(3000).chunk("empty.md", List.of()).isEmpty());
        assertTrue(new MarkdownChunker(3000).chunk("blank.md", List.of("", "  ")).isEmpty());
        assertFalse(new MarkdownChunker(3000).chunk("h.md", List.of("## Только заголовок")).isEmpty());
    }
}
