package com.ilyalivingstone.aiadvent.day24.cli;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.ilyalivingstone.aiadvent.day24.retrieval.RetrieverFactory;
import com.ilyalivingstone.aiadvent.day24.server.CitationServer;
import com.ilyalivingstone.aiadvent.day24.server.Json;
import com.ilyalivingstone.aiadvent.day24.service.CitationService;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Set;

/**
 * {@code serve}: долгоживущий loopback retrieval-сервис Day 24.
 *
 * <p>Индексы и bge-m3 загружаются один раз; команда печатает
 * {@code CITATION_SERVICE_READY {...}} и работает до SIGTERM/SIGINT. Host
 * запускает её лениво и переиспользует для всех вопросов run.</p>
 */
public final class ServeCommand implements Command {

    private static final ObjectMapper MAPPER = Json.MAPPER;
    private static final Set<String> VALUE_OPTIONS = Set.of(
            "index", "port", "token", "embedder", "embedding-model");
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
        String token = args.require("token");
        if (token.length() < 16) {
            throw new CliException(ExitCodes.ARGUMENTS, "--token должен быть не короче 16 символов");
        }
        int port = args.integer("port", 0);
        if (port < 0 || port > 65_535) {
            throw new CliException(ExitCodes.ARGUMENTS, "--port должен быть в диапазоне 0..65535");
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
                throw new CliException(ExitCodes.MISSING_INPUT,
                        "нет каталога индекса: " + indexDir
                                + "; передайте готовый индекс через --index PATH");
            }
            indexDirs.add(indexDir);
        }

        boolean allowFixture = args.has("allow-fixture-index");
        String embedder = args.get("embedder", RetrieverFactory.BGE_M3);
        Path modelPath = ModelOptions.resolve(args);

        try (RetrieverFactory.OpenedIndexes opened = RetrieverFactory.openAll(
                indexDirs, embedder, modelPath, allowFixture, true)) {
            CitationService service = new CitationService(opened.retrievers());
            try (CitationServer server = new CitationServer(service, token, port)) {
                int actualPort = server.start();
                System.out.println(CitationServer.READY_PREFIX
                        + MAPPER.writeValueAsString(Json.ready(actualPort, service.indexInfos())));
                System.out.flush();

                Thread hook = new Thread(server::close, "day24-citations-server-shutdown");
                Runtime.getRuntime().addShutdownHook(hook);
                try {
                    server.awaitStopped();
                } finally {
                    try {
                        Runtime.getRuntime().removeShutdownHook(hook);
                    } catch (IllegalStateException ignored) {
                        // JVM уже завершается; hook сам закроет сервер.
                    }
                }
            }
        }
        return ExitCodes.SUCCESS;
    }

    @Override
    public String usage() {
        return """
                serve — постоянный loopback retrieval-сервис Day 24 (индексы и модель загружаются один раз)

                  --index s1|s2|PATH    каталог индекса; опция повторяемая (например, --index s1 --index s2)
                  --token TEXT          обязательный shared token (>= 16 символов), header X-Citation-Token
                  --port N              0 — эфемерный порт (default 0)
                  --embedder NAME       bge-m3|hash-256 (hash-256 только с --allow-fixture-index)
                  --embedding-model PATH путь к bge-m3 (default EMBEDDING_MODEL_PATH)
                  --allow-fixture-index разрешить hash-* индекс (только offline-тесты)

                Печатает: CITATION_SERVICE_READY {"port":...,"indexes":[...],"score_semantics":"lucene-cosine"}
                Маршруты: GET /health (без token), POST /search, POST /context (token).
                """;
    }
}
