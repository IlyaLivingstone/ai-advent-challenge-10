package com.ilyalivingstone.aiadvent.day24.index;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;

/** Имена файлов, из которых состоит каталог индекса. */
public final class IndexFiles {

    public static final String META = "index-meta.json";
    public static final String CHUNKS_COPY = "chunks.jsonl";
    public static final String CACHE = "vectors.bin";
    public static final String VECTORS = "vectors.jsonl";
    public static final String DIAGNOSTICS = "vectors-diagnostics.json";
    public static final String VERIFY_REPORT = "verify-report.json";

    private IndexFiles() {
    }

    public static Path meta(Path indexDir) {
        return indexDir.resolve(META);
    }

    public static Path chunksCopy(Path indexDir) {
        return indexDir.resolve(CHUNKS_COPY);
    }

    public static Path cache(Path indexDir) {
        return indexDir.resolve(CACHE);
    }

    public static Path vectors(Path indexDir) {
        return indexDir.resolve(VECTORS);
    }

    public static Path diagnostics(Path indexDir) {
        return indexDir.resolve(DIAGNOSTICS);
    }

    /** Проверяет, что каталог индекса существует. */
    public static void requireIndexDir(Path indexDir) throws IOException {
        if (!Files.isDirectory(indexDir)) {
            throw new IOException("нет каталога индекса: " + indexDir);
        }
        if (!Files.isRegularFile(meta(indexDir))) {
            throw new IOException("нет " + META + " в " + indexDir);
        }
    }
}
