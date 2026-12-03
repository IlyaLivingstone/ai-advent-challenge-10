package com.ilyalivingstone.aiadvent.day23.cli;

import com.fasterxml.jackson.databind.JsonNode;
import com.ilyalivingstone.aiadvent.day23.matrix.BatchResult;
import com.ilyalivingstone.aiadvent.day23.matrix.MatrixService;
import com.ilyalivingstone.aiadvent.day23.matrix.RequestException;
import com.ilyalivingstone.aiadvent.day23.retrieval.RetrieverFactory;
import com.ilyalivingstone.aiadvent.day23.server.Json;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Set;

/**
 * {@code batch}: локальный запуск матрицы из JSON-файла без HTTP-сервера.
 *
 * <p>Тот же {@link MatrixService#batch}, что у {@code POST /batch}; нужен для
 * offline-проверки и отладки. В выводе только items/aggregates без текста
 * чанков.</p>
 */
public final class BatchCommand implements Command {

    private static final Set<String> VALUE_OPTIONS = Set.of(
            "index", "request", "out", "embedder", "embedding-model");
    private static final Set<String> FLAG_OPTIONS = Set.of("allow-fixture-index");

    @Override
    public Set<String> valueOptions() {
        return VALUE_OPTIONS;
    }

    @Override
    public Set<String> flagOptions() {
        return FLAG_OPTIONS;
    }

    @Override
    public int run(Args args) throws Exception {
        Path requestFile = args.path("request");
        if (!Files.isRegularFile(requestFile)) {
            throw new CliException(ExitCodes.MISSING_INPUT, "нет файла запроса: " + requestFile);
        }
        if (Files.size(requestFile) > 1024 * 1024) {
            throw new CliException(ExitCodes.ARGUMENTS, "файл запроса больше 1 MiB");
        }
        JsonNode request;
        try {
            request = Json.MAPPER.readTree(requestFile.toFile());
        } catch (com.fasterxml.jackson.core.JacksonException e) {
            throw new CliException(ExitCodes.DATA, "невалидный JSON в " + requestFile + ": "
                    + e.getMessage());
        }

        List<String> rawIndexes = args.values("index");
        if (rawIndexes.isEmpty()) {
            throw new CliException(ExitCodes.ARGUMENTS,
                    "нужен хотя бы один --index s1|s2|PATH (можно повторять)");
        }
        List<Path> indexDirs = new ArrayList<>(rawIndexes.size());
        for (String raw : rawIndexes) {
            Path indexDir = IndexPaths.resolve(raw);
            if (!Files.isDirectory(indexDir)) {
                throw new CliException(ExitCodes.MISSING_INPUT, "нет каталога индекса: " + indexDir);
            }
            indexDirs.add(indexDir);
        }

        boolean allowFixture = args.has("allow-fixture-index");
        String embedder = args.get("embedder", RetrieverFactory.BGE_M3);
        Path modelPath = ModelOptions.resolve(args);

        try (RetrieverFactory.OpenedIndexes opened = RetrieverFactory.openAll(
                indexDirs, embedder, modelPath, allowFixture, true)) {
            MatrixService service = new MatrixService(opened.retrievers());
            BatchResult result;
            try {
                result = service.batch(request);
            } catch (RequestException e) {
                throw new CliException(e.status() == 409 ? ExitCodes.DATA : ExitCodes.ARGUMENTS,
                        e.code() + ": " + e.getMessage());
            }
            String json = Json.MAPPER.writerWithDefaultPrettyPrinter()
                    .writeValueAsString(Json.batch(result));
            String out = args.get("out");
            if (out == null || out.isBlank()) {
                System.out.println(json);
            } else {
                Path path = Path.of(out);
                Path parent = path.toAbsolutePath().normalize().getParent();
                if (parent != null) {
                    Files.createDirectories(parent);
                }
                Files.writeString(path, json);
                System.out.println("written: " + path);
            }
        }
        return ExitCodes.SUCCESS;
    }

    @Override
    public String usage() {
        return """
                batch — матрица вопросов × вариантов × индексов из JSON-файла (без HTTP, без LLM)

                  --request FILE        JSON тела POST /batch (обязателен)
                  --index s1|s2|PATH    индекс; опция повторяемая
                  --embedder NAME       bge-m3|hash-256 (hash-256 только с --allow-fixture-index)
                  --embedding-model PATH путь к bge-m3 (default EMBEDDING_MODEL_PATH)
                  --allow-fixture-index разрешить hash-* индекс (только offline-тесты)
                  --out FILE            записать ответ вместо stdout
                """;
    }
}
