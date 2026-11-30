package com.ilyalivingstone.aiadvent.day21;

import com.ilyalivingstone.aiadvent.day21.chunk.JavaAstChunker;
import com.ilyalivingstone.aiadvent.day21.model.RawChunk;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

class JavaAstChunkerTest {

    @TempDir
    Path tmp;

    private static final String SOURCE = """
            package ru.a3lab.demo;

            import java.util.List;

            /**
             * Демо-сервис.
             */
            public class DemoService {

                private final List<String> items;

                public DemoService(List<String> items) {
                    this.items = items;
                }

                /**
                 * Считает элементы.
                 */
                public int count(String prefix) {
                    return items.size();
                }

                static class Inner {
                    void ping() {
                    }
                }
            }
            """;

    @Test
    void splitsIntoClassMethodConstructorAndNestedType() throws Exception {
        Path file = tmp.resolve("DemoService.java");
        Files.writeString(file, SOURCE);
        List<RawChunk> chunks = new JavaAstChunker(160, 8000).chunk(file, "DemoService.java");

        assertEquals(List.of("class", "constructor", "method", "class", "method"),
                chunks.stream().map(RawChunk::symbolKind).toList());
        assertEquals("DemoService", chunks.get(0).symbol());
        assertEquals("ru.a3lab.demo.DemoService", chunks.get(0).fqn());
        assertEquals("ru.a3lab.demo.DemoService#count(String)", chunks.get(2).fqn());
        assertEquals("ru.a3lab.demo.DemoService.Inner#ping()", chunks.get(4).fqn());
        assertTrue(chunks.get(0).text().contains("public class DemoService"));
        assertTrue(chunks.get(2).text().contains("return items.size();"));
        assertTrue(chunks.get(2).text().contains("Считает элементы."));
        assertTrue(chunks.get(4).text().contains("void ping()"));
    }

    @Test
    void lineRangesMatchSource() throws Exception {
        Path file = tmp.resolve("DemoService.java");
        Files.writeString(file, SOURCE);
        List<String> lines = Files.readAllLines(file);
        List<RawChunk> chunks = new JavaAstChunker(160, 8000).chunk(file, "DemoService.java");
        for (RawChunk chunk : chunks) {
            assertTrue(chunk.startLine() >= 1);
            assertTrue(chunk.endLine() <= lines.size());
            assertTrue(chunk.startLine() <= chunk.endLine());
            if (!chunk.symbolKind().equals("class")) {
                String expected = String.join("\n",
                        lines.subList(chunk.startLine() - 1, chunk.endLine()));
                assertEquals(expected, chunk.text());
            }
        }
        RawChunk method = chunks.get(2);
        assertEquals(16, method.startLine());
        assertEquals(21, method.endLine());
    }

    @Test
    void splitsOverlongMethodIntoWindows() throws Exception {
        StringBuilder source = new StringBuilder("class Big {\n    void run() {\n");
        for (int i = 0; i < 300; i++) {
            source.append("        int x").append(i).append(" = ").append(i).append(";\n");
        }
        source.append("    }\n}\n");
        Path file = tmp.resolve("Big.java");
        Files.writeString(file, source.toString());
        List<RawChunk> chunks = new JavaAstChunker(80, 8000).chunk(file, "Big.java");
        List<RawChunk> methodParts = chunks.stream().filter(c -> c.symbol().equals("run")).toList();
        assertTrue(methodParts.size() > 1);
        for (RawChunk part : methodParts) {
            assertTrue(part.endLine() - part.startLine() + 1 <= 80);
            assertTrue(part.title().contains("[часть "));
            assertEquals("split", part.note());
        }
    }

    @Test
    void brokenFileStillBecomesChunk() throws Exception {
        Path file = tmp.resolve("Broken.java");
        Files.writeString(file, "class Broken { void x( { }\n");
        List<RawChunk> chunks = new JavaAstChunker(160, 8000).chunk(file, "Broken.java");
        assertEquals(1, chunks.size());
        assertEquals("file", chunks.get(0).symbolKind());
        assertTrue(chunks.get(0).note().startsWith("parse_error"));
    }
}
