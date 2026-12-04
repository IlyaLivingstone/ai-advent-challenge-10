package com.ilyalivingstone.aiadvent.day24.cli;

import java.nio.file.InvalidPathException;
import java.nio.file.Path;

/**
 * Разрешение опции {@code --index} для Day 24.
 *
 * <p>Порядок для {@code s1}/{@code s2}: явный путь из CLI важнее
 * {@code CITATION_INDEX_DIR_S1}/{@code CITATION_INDEX_DIR_S2}, затем локальная
 * git-ignored копия {@code data/index-s1|2}. Любой другой аргумент — путь к
 * каталогу индекса (id = basename).</p>
 */
public final class IndexPaths {

    public static final String ENV_INDEX_DIR_S1 = "CITATION_INDEX_DIR_S1";
    public static final String ENV_INDEX_DIR_S2 = "CITATION_INDEX_DIR_S2";
    public static final String DATA_DIR = "data";
    public static final String INDEX_DIR_S1 = "index-s1";
    public static final String INDEX_DIR_S2 = "index-s2";

    private IndexPaths() {
    }

    /** @param raw значение {@code --index}; {@code s1}/{@code s2} или путь */
    public static Path resolve(String raw) {
        if (raw == null || raw.isBlank()) {
            throw new CliException(ExitCodes.ARGUMENTS,
                    "пустой --index: нужен s1, s2 или путь к готовому индексу");
        }
        String value = raw.trim();
        try {
            if ("s1".equals(value)) {
                String env = System.getenv(ENV_INDEX_DIR_S1);
                return env == null || env.isBlank()
                        ? defaultProjectDataIndex(INDEX_DIR_S1)
                        : Path.of(env);
            }
            if ("s2".equals(value)) {
                String env = System.getenv(ENV_INDEX_DIR_S2);
                return env == null || env.isBlank()
                        ? defaultProjectDataIndex(INDEX_DIR_S2)
                        : Path.of(env);
            }
            return Path.of(value);
        } catch (InvalidPathException e) {
            throw new CliException(ExitCodes.ARGUMENTS,
                    "некорректный путь индекса: " + value + " (" + e.getMessage() + ")");
        }
    }

    /**
     * Default {@code <project>/data/index-s1|2}. Host запускает Maven с
     * {@code cwd=runner/}, поэтому project root — родитель {@code runner};
     * при запуске из корня проекта берётся текущий каталог.
     */
    private static Path defaultProjectDataIndex(String name) {
        Path cwd = Path.of("").toAbsolutePath().normalize();
        Path fileName = cwd.getFileName();
        Path projectRoot = fileName != null && "runner".equals(fileName.toString())
                ? cwd.getParent()
                : cwd;
        if (projectRoot == null) {
            projectRoot = cwd;
        }
        return projectRoot.resolve(DATA_DIR).resolve(name);
    }
}
