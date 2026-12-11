package com.ilyalivingstone.aiadvent.day28.cli;

import java.nio.file.InvalidPathException;
import java.nio.file.Path;

/**
 * Путь к модели эмбеддингов bge-m3: {@code --embedding-model} важнее
 * {@code EMBEDDING_MODEL_PATH}.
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
}
