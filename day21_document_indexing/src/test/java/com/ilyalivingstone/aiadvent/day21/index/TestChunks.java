package com.ilyalivingstone.aiadvent.day21.index;

import com.ilyalivingstone.aiadvent.day21.embed.Embedder;
import com.ilyalivingstone.aiadvent.day21.io.JsonlWriter;
import com.ilyalivingstone.aiadvent.day21.model.Chunk;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;

/** Общие фикстуры индексаторов: синтетические чанки с полными метаданными. */
final class TestChunks {

    static final String DOC_TEXT = "Первый документ курса про обновление журнала RC_F.\n"
            + "Второй абзац объясняет, как сервис меняет статус записи.";
    static final String SYNTHETIC_TEXT = "class Demo: методы run(), stop(), описание класса.";
    static final String CODE_TEXT = "public final class Demo { void run() { } void stop() { } }";

    private TestChunks() {
    }

    static Chunk doc(String id, String section, String text) {
        return new Chunk(
                id, "docs/intro.md", "doc", "doc-section", section, null,
                section, null, 1, 3, text,
                "readme", section, "structured", false, null, 0, text.length());
    }

    static Chunk synthetic(String id, String section, String text) {
        return new Chunk(
                id, "src/main/java/a/Demo.java", "code", "class", "Demo", "a.Demo",
                "class Demo", null, 1, 3, text,
                "code", section, "structured", true, "class-summary", null, null);
    }

    static Chunk fixed(String id, String section, String text, int startChar) {
        return new Chunk(
                id, "docs/fixed.md", "doc", "fixed-window", null, null,
                section, null, 1, 2, text,
                "article", section, "fixed", false, null, startChar, startChar + text.length());
    }

    static Path write(Path file, List<Chunk> chunks) throws IOException {
        Files.createDirectories(file.toAbsolutePath().getParent());
        try (JsonlWriter writer = new JsonlWriter(file)) {
            for (Chunk chunk : chunks) {
                writer.write(chunk);
            }
        }
        return file;
    }

    /** Три structured-чанка: doc, synthetic class-summary и ещё один doc. */
    static List<Chunk> defaultChunks() {
        return List.of(
                doc("0000000000000001", "Введение", DOC_TEXT),
                synthetic("0000000000000002", "a.Demo", SYNTHETIC_TEXT),
                doc("0000000000000003", "Модули", "Модуль transport отвечает за приём файлов."));
    }

    /** Два fixed-чанка для проверки strategy=fixed. */
    static List<Chunk> fixedChunks() {
        return List.of(
                fixed("0000000000000011", "Fixed window", "Фиксированное окно текста для offsets.", 0),
                fixed("0000000000000012", "Fixed window", "Второе фиксированное окно текста.", 500));
    }

    static LuceneIndexBuilder.Result build(Path indexDir, Path chunksFile, Embedder embedder) throws Exception {
        return LuceneIndexBuilder.build(chunksFile, indexDir, IndexFiles.cache(indexDir), embedder,
                LuceneIndexBuilder.Progress.silent());
    }
}
