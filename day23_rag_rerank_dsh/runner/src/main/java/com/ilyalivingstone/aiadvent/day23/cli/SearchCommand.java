package com.ilyalivingstone.aiadvent.day23.cli;

import com.fasterxml.jackson.databind.node.ObjectNode;
import com.ilyalivingstone.aiadvent.day23.matrix.MatrixService;
import com.ilyalivingstone.aiadvent.day23.matrix.RequestException;
import com.ilyalivingstone.aiadvent.day23.matrix.SearchResult;
import com.ilyalivingstone.aiadvent.day23.retrieval.IndexRetriever;
import com.ilyalivingstone.aiadvent.day23.retrieval.RetrieverFactory;
import com.ilyalivingstone.aiadvent.day23.server.Json;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Set;

/**
 * {@code search}: диагностический поиск пайплайна {@code vector} без LLM.
 *
 * <p>Печатает тот же JSON, что {@code POST /search}, и никогда не выводит
 * текст чанка. Удобно для offline-проверки индекса без запуска сервера.</p>
 */
public final class SearchCommand implements Command {

    private static final Set<String> VALUE_OPTIONS = Set.of(
            "index", "query", "top-k", "similarity-threshold",
            "embedder", "embedding-model", "out");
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
        String query = args.require("query");
        int topK = args.integer("top-k", 5);
        Path indexDir = IndexPaths.resolve(args.get("index", "s1"));
        if (!Files.isDirectory(indexDir)) {
            throw new CliException(ExitCodes.MISSING_INPUT, "нет каталога индекса: " + indexDir);
        }
        boolean allowFixture = args.has("allow-fixture-index");
        String embedder = args.get("embedder", RetrieverFactory.BGE_M3);
        Path modelPath = ModelOptions.resolve(args);

        ObjectNode request = Json.MAPPER.createObjectNode();
        request.put("query", query);
        request.put("index", IndexRetriever.indexIdOf(indexDir));
        request.put("top_k", topK);
        Double threshold = args.doubleValue("similarity-threshold", null);
        if (threshold != null) {
            request.put("similarity_threshold", threshold);
        }

        try (RetrieverFactory.OpenedIndexes opened = RetrieverFactory.openAll(
                List.of(indexDir), embedder, modelPath, allowFixture, true)) {
            MatrixService service = new MatrixService(opened.retrievers());
            SearchResult result;
            try {
                result = service.search(request);
            } catch (RequestException e) {
                throw new CliException(e.status() == 409 ? ExitCodes.DATA : ExitCodes.ARGUMENTS,
                        e.code() + ": " + e.getMessage());
            }
            String json = Json.MAPPER.writerWithDefaultPrettyPrinter()
                    .writeValueAsString(Json.search(result));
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
                search — диагностический vector-поиск по индексу Day 21 (без LLM)

                  --index s1|s2|PATH    индекс (default: s1; s1/s2 — из RERANK_INDEX_DIR_S1/_S2)
                  --query TEXT          запрос (обязателен)
                  --top-k N             размер выдачи, 1..20 (default 5)
                  --similarity-threshold F  порог для поля passes_threshold (0..1, не фильтрует)
                  --embedder NAME       bge-m3|hash-256 (hash-256 только с --allow-fixture-index)
                  --embedding-model PATH путь к bge-m3 (default EMBEDDING_MODEL_PATH)
                  --allow-fixture-index разрешить hash-* индекс (только offline-тесты)
                  --out FILE            записать JSON вместо stdout
                """;
    }
}
