package com.ilyalivingstone.aiadvent.day22.cli;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.ilyalivingstone.aiadvent.day22.retrieval.HybridRetriever;
import com.ilyalivingstone.aiadvent.day22.retrieval.RetrievalConfig;
import com.ilyalivingstone.aiadvent.day22.retrieval.RetrievalResult;
import com.ilyalivingstone.aiadvent.day22.retrieval.RetrieverFactory;
import com.ilyalivingstone.aiadvent.day22.retrieval.SearchHit;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Instant;
import java.util.List;
import java.util.Locale;
import java.util.Set;

/**
 * Команда {@code search}: гибридный retrieval без LLM.
 *
 * <p>Печатает метаданные и оценки, но не приватный текст чанка, если не задан
 * локальный флаг {@code --show-text}. JSON evidence пишется только в явно
 * указанный {@code --out} (обычно git-ignored {@code data/raw/}) и по
 * умолчанию тоже без текста.</p>
 */
public final class SearchCommand implements Command {

    private static final ObjectMapper MAPPER = new ObjectMapper();

    private static final Set<String> VALUE_OPTIONS = Set.of(
            "index", "query", "top-k", "candidate-pool", "rrf-k", "embedder", "embedding-model", "out");
    private static final Set<String> FLAG_OPTIONS = Set.of(
            "show-text", "bm25-only", "allow-fixture-index");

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
        if (args.has("help")) {
            System.out.println(usage());
            return ExitCodes.SUCCESS;
        }
        String query = args.require("query");
        int topK = args.integer("top-k", RetrievalConfig.DEFAULT_TOP_K);
        if (topK < 1 || topK > RetrievalConfig.MAX_TOP_K) {
            throw new CliException(ExitCodes.ARGUMENTS,
                    "--top-k должен быть в диапазоне 1.." + RetrievalConfig.MAX_TOP_K
                            + ", получено " + topK);
        }
        int candidatePool = args.integer("candidate-pool", RetrievalConfig.DEFAULT_CANDIDATE_POOL);
        if (candidatePool < topK) {
            throw new CliException(ExitCodes.ARGUMENTS,
                    "--candidate-pool (" + candidatePool + ") должен быть >= --top-k (" + topK + ")");
        }
        int rrfK = args.integer("rrf-k", RetrievalConfig.DEFAULT_RRF_K);
        if (rrfK < 1) {
            throw new CliException(ExitCodes.ARGUMENTS, "--rrf-k должен быть >= 1, получено " + rrfK);
        }

        boolean bm25Only = args.has("bm25-only");
        boolean allowFixture = args.has("allow-fixture-index");
        boolean showText = args.has("show-text");
        Path indexDir = IndexPaths.resolve(args.get("index"));
        if (!Files.isDirectory(indexDir)) {
            throw new CliException(ExitCodes.MISSING_INPUT,
                    "нет каталога индекса: " + indexDir
                            + "; передайте готовый индекс Day 21 через --index PATH "
                            + "или скопируйте его в git-ignored data/index-s1");
        }

        String embedderName = bm25Only
                ? RetrieverFactory.BM25
                : args.get("embedder", RetrieverFactory.BGE_M3);
        Path modelPath = bm25Only ? null : ModelOptions.resolve(args);
        RetrievalConfig config = new RetrievalConfig(topK, candidatePool, rrfK,
                true, !bm25Only, true, allowFixture);

        try (HybridRetriever retriever = RetrieverFactory.open(
                indexDir, embedderName, modelPath, allowFixture, config)) {
            long startNanos = System.nanoTime();
            List<SearchHit> hits = retriever.retrieve(query, topK);
            long durationMs = (System.nanoTime() - startNanos) / 1_000_000L;
            RetrievalResult result = new RetrievalResult(query, retriever.indexId(), topK, hits, durationMs);

            String out = args.get("out");
            if (out != null && !out.isBlank()) {
                writeEvidence(Path.of(out), result, retriever, config, showText);
            }
            printResult(result, retriever, config, indexDir, showText);
        }
        return ExitCodes.SUCCESS;
    }

    private static void printResult(RetrievalResult result, HybridRetriever retriever,
                                    RetrievalConfig config, Path indexDir, boolean showText) {
        List<SearchHit> hits = result.hits();
        System.out.printf(Locale.ROOT,
                "index=%s docs=%d dir=%s top_k=%d candidate_pool=%d rrf_k=%d bm25=%s knn=%s "
                        + "embedder=%s hits=%d duration_ms=%d%n",
                result.indexId(),
                retriever.meta().chunks(),
                displayPath(indexDir),
                result.topK(),
                config.candidatePool(),
                config.rrfK(),
                config.bm25(),
                config.knn(),
                retriever.meta().embedder(),
                hits.size(),
                result.durationMs());
        for (int i = 0; i < hits.size(); i++) {
            SearchHit hit = hits.get(i);
            System.out.printf(Locale.ROOT,
                    "%d. chunk_id=%s file=%s:%s source=%s section=%s synthetic=%s "
                            + "bm25_rank=%s bm25_score=%s vector_rank=%s vector_score=%s rrf=%s%n",
                    i + 1,
                    hit.chunkId(),
                    hit.file(),
                    hit.lines(),
                    textOrDash(hit.source()),
                    textOrDash(hit.section()),
                    hit.synthetic(),
                    rankOrDash(hit.bm25Rank()),
                    scoreOrDash(hit.bm25Score()),
                    rankOrDash(hit.vectorRank()),
                    scoreOrDash(hit.vectorScore()),
                    scoreOrDash(hit.rrfScore()));
            if (showText) {
                System.out.println("   text (private, --show-text):");
                hit.text().lines().forEach(line -> System.out.println("   | " + line));
            }
        }
        if (!showText) {
            System.out.println("(текст чанков скрыт; локально: --show-text)");
        }
    }

    private static void writeEvidence(Path out, RetrievalResult result, HybridRetriever retriever,
                                      RetrievalConfig config, boolean showText) throws CliException {
        ObjectNode root = MAPPER.createObjectNode();
        root.put("schema_version", 1);
        root.put("command", "search");
        root.put("generated_at", Instant.now().toString());
        root.put("query", result.query());

        ObjectNode index = root.putObject("index");
        index.put("id", result.indexId());
        index.put("dir", displayPath(retriever.indexDir()));
        index.put("strategy", retriever.meta().strategy());
        index.put("chunks", retriever.meta().chunks());
        index.put("embedder", retriever.meta().embedder());
        index.put("dim", retriever.meta().dim());

        ObjectNode params = root.putObject("params");
        params.put("top_k", result.topK());
        params.put("candidate_pool", config.candidatePool());
        params.put("rrf_k", config.rrfK());
        params.put("bm25", config.bm25());
        params.put("knn", config.knn());

        root.put("duration_ms", result.durationMs());
        ArrayNode hits = root.putArray("hits");
        for (int i = 0; i < result.hits().size(); i++) {
            SearchHit hit = result.hits().get(i);
            ObjectNode node = hits.addObject();
            node.put("rank", i + 1);
            node.put("chunk_id", hit.chunkId());
            node.put("source", hit.source());
            node.put("title", hit.title());
            node.put("file", hit.file());
            node.put("section", hit.section());
            node.put("lines", hit.lines());
            node.put("start_line", hit.startLine());
            node.put("end_line", hit.endLine());
            node.put("synthetic", hit.synthetic());
            putNullable(node, "bm25_rank", hit.bm25Rank());
            putNullable(node, "bm25_score", hit.bm25Score());
            putNullable(node, "vector_rank", hit.vectorRank());
            putNullable(node, "vector_score", hit.vectorScore());
            node.put("rrf_score", hit.rrfScore());
            if (showText) {
                node.put("text", hit.text());
            }
        }

        Path absolute = out.toAbsolutePath().normalize();
        Path parent = absolute.getParent();
        try {
            if (parent != null) {
                Files.createDirectories(parent);
            }
            MAPPER.writerWithDefaultPrettyPrinter().writeValue(absolute.toFile(), root);
        } catch (IOException e) {
            throw new CliException(ExitCodes.DATA,
                    "не удалось записать evidence " + displayPath(out) + ": " + e.getMessage());
        }
        System.out.println("evidence: " + displayPath(out)
                + (showText ? " (с приватным текстом; файл должен быть git-ignored)" : ""));
    }

    private static void putNullable(ObjectNode node, String field, Integer value) {
        if (value == null) {
            node.putNull(field);
        } else {
            node.put(field, value);
        }
    }

    private static void putNullable(ObjectNode node, String field, Double value) {
        if (value == null) {
            node.putNull(field);
        } else {
            node.put(field, value);
        }
    }

    private static String rankOrDash(Integer rank) {
        return rank == null ? "-" : Integer.toString(rank);
    }

    private static String scoreOrDash(Double score) {
        return score == null ? "-" : String.format(Locale.ROOT, "%.6f", score);
    }

    private static String scoreOrDash(double score) {
        return String.format(Locale.ROOT, "%.6f", score);
    }

    private static String textOrDash(String value) {
        if (value == null || value.isBlank()) {
            return "-";
        }
        return value.replace('\n', ' ').replace('\r', ' ').trim();
    }

    /**
     * Путь без абсолютного домашнего префикса: относительно cwd либо
     * {@code <home>/...}. В git-ignored evidence это безопасно, но не
     * раскрывает абсолютный домашний путь при копировании.
     */
    static String displayPath(Path path) {
        Path absolute = path.toAbsolutePath().normalize();
        Path cwd = Path.of("").toAbsolutePath().normalize();
        if (absolute.startsWith(cwd)) {
            Path relative = cwd.relativize(absolute);
            return relative.toString().isEmpty() ? "." : relative.toString();
        }
        String home = System.getProperty("user.home");
        if (home != null && !home.isBlank()) {
            Path homePath = Path.of(home).toAbsolutePath().normalize();
            if (absolute.startsWith(homePath)) {
                return "<home>/" + homePath.relativize(absolute);
            }
        }
        Path name = absolute.getFileName();
        return name == null ? absolute.toString() : name.toString();
    }

    @Override
    public String usage() {
        return """
                search — гибридный BM25+kNN+RRF поиск по готовому Lucene-индексу Day 21

                  --index s1|s2|PATH    каталог индекса (default: RAG_INDEX_DIR, иначе data/index-s1)
                  --query TEXT          запрос (обязателен)
                  --top-k N             сколько чанков вернуть, 1..20 (default 5)
                  --candidate-pool N    кандидатов на ветку BM25/kNN, >= top-k (default 50)
                  --rrf-k N             константа RRF (default 60)
                  --embedder NAME       bge-m3|hash-256 (hash-256 только с --allow-fixture-index)
                  --embedding-model PATH путь к bge-m3 (default EMBEDDING_MODEL_PATH)
                  --bm25-only           без kNN и без модели (offline)
                  --allow-fixture-index разрешить hash-* индекс (только offline-тесты)
                  --out FILE            JSON evidence (по умолчанию без приватного текста)
                  --show-text           локально печатать/сохранять текст чанка (приватно)

                Пример:
                  mvn -q exec:java -Dexec.args="search --index s1 --query '...' --top-k 5 \\
                    --out data/raw/search.json"
                """;
    }
}
