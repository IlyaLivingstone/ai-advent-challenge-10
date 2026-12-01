package com.ilyalivingstone.aiadvent.day22.cli;

import java.nio.file.InvalidPathException;
import java.nio.file.Path;

/**
 * Разрешение пути к модели эмбеддингов bge-m3: {@code --embedding-model}
 * важнее {@code EMBEDDING_MODEL_PATH}.
 *
 * <p>Опция называется {@code --embedding-model}, а не {@code --model}, потому
 * что {@code --model} в командах {@code ask}/{@code eval} — имя LLM
 * (например, {@code deepseek-chat}). Ключей и других секретов здесь нет.</p>
 */
public final class ModelOptions {

    public static final String ENV_MODEL_PATH = "EMBEDDING_MODEL_PATH";
    public static final String EMBEDDING_MODEL_OPTION = "embedding-model";

    private ModelOptions() {
    }

    /** @return путь из {@code --embedding-model}/{@code EMBEDDING_MODEL_PATH} или {@code null} */
    public static Path resolve(Args args) {
        String value = args.get(EMBEDDING_MODEL_OPTION);
        if (value == null || value.isBlank()) {
            value = System.getenv(ENV_MODEL_PATH);
        }
        if (value == null || value.isBlank()) {
            return null;
        }
        try {
            return Path.of(value);
        } catch (InvalidPathException e) {
            throw new CliException(ExitCodes.ARGUMENTS,
                    "некорректный путь к модели: " + e.getMessage());
        }
    }

    /** Как {@link #resolve(Args)}, но без пути бросает exit 3 с подсказкой. */
    public static Path require(Args args) {
        Path path = resolve(args);
        if (path == null) {
            throw new CliException(ExitCodes.MISSING_INPUT,
                    "не задан путь к модели эмбеддингов: export " + ENV_MODEL_PATH
                            + "=<каталог bge-m3> или передайте --" + EMBEDDING_MODEL_OPTION + " PATH");
        }
        return path;
    }
}
