package com.ilyalivingstone.aiadvent.day22.cli;

import com.ilyalivingstone.aiadvent.day22.eval.EvalEvidence;
import com.ilyalivingstone.aiadvent.day22.eval.ExperimentRunner;
import com.ilyalivingstone.aiadvent.day22.eval.FixtureIndexBuilder;
import com.ilyalivingstone.aiadvent.day22.eval.QuestionSet;
import com.ilyalivingstone.aiadvent.day22.llm.DeepSeekClient;
import com.ilyalivingstone.aiadvent.day22.llm.FakeLlmClient;
import com.ilyalivingstone.aiadvent.day22.llm.LlmClient;
import com.ilyalivingstone.aiadvent.day22.llm.LlmException;
import com.ilyalivingstone.aiadvent.day22.llm.LlmSettings;
import com.ilyalivingstone.aiadvent.day22.llm.RagMode;
import com.ilyalivingstone.aiadvent.day22.retrieval.HybridRetriever;
import com.ilyalivingstone.aiadvent.day22.retrieval.RetrievalConfig;
import com.ilyalivingstone.aiadvent.day22.retrieval.RetrievalException;
import com.ilyalivingstone.aiadvent.day22.retrieval.RetrieverFactory;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.InvalidPathException;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;

/**
 * Команда {@code eval}: 10 контрольных вопросов × режимы {@code rag}/
 * {@code no-rag}.
 *
 * <p>Сначала один retrieval на вопрос (top-k), затем по одному LLM-вызову на
 * режим с одной моделью, температурой и top-k. Raw evidence (prompts,
 * answers, retrieved ids) пишется в git-ignored {@code data/raw/**};
 * коммитируемые агрегаты строит {@code report}. {@code --resume} не
 * повторяет успешно сохранённые пары, поэтому повторный запуск не оплачивает
 * те же ответы снова. Ошибки API сохраняются как {@code error}, не
 * подменяются mock-ответом.</p>
 *
 * <p>Offline-режим ({@code --fixture-chunks ... --embedder hash-256
 * --allow-fixture-index --llm fake}) не требует модели/сети/ключа и
 * используется в {@code run.sh --offline} и CI.</p>
 */
public final class EvalCommand implements Command {

    public static final String DEFAULT_OUT_DIR = "data/raw/experiment";
    public static final String DEFAULT_FAKE_RESPONSES = AskCommand.DEFAULT_FAKE_RESPONSES;

    private static final Set<String> VALUE_OPTIONS = Set.of(
            "questions", "index", "index-key", "top-k", "candidate-pool", "rrf-k",
            "embedder", "embedding-model", "modes", "llm", "fake-responses", "model", "base-url",
            "out-dir", "experiment-id", "fixture-chunks");
    private static final Set<String> FLAG_OPTIONS = Set.of(
            "resume", "retrieval-only", "allow-fixture-index");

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
        Path outDir = outDir(args);
        AskCommand.requireRawEvidencePath(outDir);
        String experimentId = experimentId(args, outDir);
        Path questionsFile = args.path("questions", Path.of("questions.json"));
        QuestionSet questionSet = QuestionSet.load(questionsFile);
        String indexKey = indexKey(args, questionSet);
        questionSet.requireGoldFor(indexKey);

        int topK = args.integer("top-k", RetrievalConfig.DEFAULT_TOP_K);
        if (topK < RetrievalConfig.DEFAULT_TOP_K || topK > RetrievalConfig.MAX_TOP_K) {
            throw new CliException(ExitCodes.ARGUMENTS,
                    "для eval --top-k должен быть в диапазоне 5.." + RetrievalConfig.MAX_TOP_K
                            + " (hit@5/coverage@5 — основные метрики), получено " + topK);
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

        boolean retrievalOnly = args.has("retrieval-only");
        boolean resume = args.has("resume");
        boolean allowFixture = args.has("allow-fixture-index");
        List<RagMode> modes = parseModes(args.get("modes", "rag,no-rag"));

        Path indexDir = resolveIndex(args, outDir, allowFixture);
        String embedderName = resolveEmbedder(args, indexDir);
        boolean bm25Only = RetrieverFactory.BM25.equalsIgnoreCase(embedderName);
        RetrievalConfig config = new RetrievalConfig(topK, candidatePool, rrfK,
                true, !bm25Only, true, allowFixture);

        LlmSettings settings = loadSettings(args);
        LlmClient llm = retrievalOnly ? null : createClient(args, settings);
        HybridRetriever retriever = null;
        try {
            retriever = RetrieverFactory.open(indexDir, embedderName,
                    ModelOptions.resolve(args), allowFixture, config);
            ExperimentRunner.Request request = new ExperimentRunner.Request(
                    questionSet,
                    SearchCommand.displayPath(questionsFile),
                    retriever,
                    indexKey,
                    config,
                    modes,
                    retrievalOnly,
                    llm,
                    settings,
                    outDir,
                    resume,
                    experimentId);
            ExperimentRunner.Outcome outcome;
            try {
                outcome = new ExperimentRunner(request).run();
            } catch (LlmException e) {
                throw llmFailure(e);
            } catch (RetrievalException e) {
                throw new CliException(ExitCodes.of(e.kind()), e.getMessage());
            }
            System.out.println("evidence: " + SearchCommand.displayPath(outDir));
            if (retrievalOnly) {
                System.out.println("retrieval-only: LLM не вызывался");
                return ExitCodes.SUCCESS;
            }
            if (outcome.errors() > 0) {
                throw new CliException(ExitCodes.LLM,
                        "часть ответов не сохранена (" + outcome.errors() + "): "
                                + String.join(", ", outcome.failedPairs())
                                + "; успешные ответы сохранены, повторите с --resume");
            }
            return ExitCodes.SUCCESS;
        } finally {
            closeQuietly(retriever);
            closeQuietly(llm);
        }
    }

    private static Path outDir(Args args) {
        String raw = args.get("out-dir", DEFAULT_OUT_DIR);
        try {
            return Path.of(raw);
        } catch (InvalidPathException e) {
            throw new CliException(ExitCodes.ARGUMENTS, "некорректный путь --out-dir: " + e.getMessage());
        }
    }

    private static String experimentId(Args args, Path outDir) {
        String raw = args.get("experiment-id");
        if (raw != null && !raw.isBlank()) {
            return raw.trim();
        }
        Path name = outDir.toAbsolutePath().normalize().getFileName();
        return name == null || name.toString().isBlank() ? "experiment" : name.toString();
    }

    private static String indexKey(Args args, QuestionSet questionSet) {
        String raw = args.get("index-key");
        if (raw != null && !raw.isBlank()) {
            return raw.trim();
        }
        if (questionSet.defaultIndex() == null || questionSet.defaultIndex().isBlank()) {
            throw new CliException(ExitCodes.ARGUMENTS,
                    "в наборе нет default_index; передайте --index-key");
        }
        return questionSet.defaultIndex();
    }

    private static List<RagMode> parseModes(String raw) {
        LinkedHashSet<RagMode> requested = new LinkedHashSet<>();
        for (String token : raw.split(",")) {
            String value = token.trim();
            if (value.isEmpty()) {
                continue;
            }
            try {
                requested.add(RagMode.parse(value));
            } catch (IllegalArgumentException e) {
                throw new CliException(ExitCodes.ARGUMENTS, "--modes: " + e.getMessage());
            }
        }
        if (requested.isEmpty()) {
            throw new CliException(ExitCodes.ARGUMENTS, "--modes не содержит режимов");
        }
        List<RagMode> ordered = new ArrayList<>();
        if (requested.contains(RagMode.RAG)) {
            ordered.add(RagMode.RAG);
        }
        if (requested.contains(RagMode.NO_RAG)) {
            ordered.add(RagMode.NO_RAG);
        }
        return List.copyOf(ordered);
    }

    private static Path resolveIndex(Args args, Path outDir, boolean allowFixture) {
        String fixtureChunks = args.get("fixture-chunks");
        if (fixtureChunks != null && !fixtureChunks.isBlank()) {
            if (!allowFixture) {
                throw new CliException(ExitCodes.ARGUMENTS,
                        "--fixture-chunks требует --allow-fixture-index (это offline-режим, не приёмочный прогон)");
            }
            Path source;
            try {
                source = Path.of(fixtureChunks);
            } catch (InvalidPathException e) {
                throw new CliException(ExitCodes.ARGUMENTS,
                        "некорректный --fixture-chunks: " + e.getMessage());
            }
            Path indexDir = outDir.resolve("fixture-index");
            try {
                FixtureIndexBuilder.Fixture fixture = FixtureIndexBuilder.build(source, indexDir);
                System.out.printf(Locale.ROOT,
                        "fixture-index: %s chunks=%d dim=%d embedder=%s (offline, не приёмочный прогон)%n",
                        SearchCommand.displayPath(indexDir), fixture.chunks(), fixture.dim(),
                        fixture.embedder());
            } catch (IOException | com.ilyalivingstone.aiadvent.day22.index.ChunkJsonlReader.ChunkFormatException e) {
                throw new CliException(ExitCodes.DATA,
                        "не удалось построить fixture-индекс: " + e.getMessage());
            }
            return indexDir;
        }
        Path indexDir = IndexPaths.resolve(args.get("index"));
        if (!Files.isDirectory(indexDir)) {
            throw new CliException(ExitCodes.MISSING_INPUT,
                    "нет каталога индекса: " + indexDir
                            + "; передайте готовый индекс Day 21 через --index PATH "
                            + "или скопируйте его в git-ignored data/index-s1");
        }
        return indexDir;
    }

    private static String resolveEmbedder(Args args, Path indexDir) {
        String raw = args.get("embedder");
        boolean fixture = indexDir.getFileName() != null
                && "fixture-index".equals(indexDir.getFileName().toString());
        if (raw == null || raw.isBlank()) {
            raw = fixture ? RetrieverFactory.HASH_256 : RetrieverFactory.BGE_M3;
        }
        String value = raw.trim().toLowerCase(Locale.ROOT);
        if (fixture && !RetrieverFactory.HASH_256.equals(value) && !RetrieverFactory.BM25.equals(value)) {
            throw new CliException(ExitCodes.ARGUMENTS,
                    "для --fixture-chunks допустим только --embedder hash-256 или bm25, получено " + raw);
        }
        return value;
    }

    private static LlmSettings loadSettings(Args args) {
        LlmSettings settings;
        try {
            settings = LlmSettings.fromEnv();
        } catch (LlmException e) {
            throw new CliException(ExitCodes.MISSING_INPUT, e.getMessage());
        }
        String model = blankToNull(args.get("model"));
        if (model != null) {
            try {
                settings = settings.withModel(model);
            } catch (IllegalArgumentException e) {
                throw new CliException(ExitCodes.ARGUMENTS, "--model: " + e.getMessage());
            }
        }
        String baseUrl = blankToNull(args.get("base-url"));
        if (baseUrl != null) {
            try {
                settings = settings.withBaseUrl(baseUrl);
            } catch (IllegalArgumentException e) {
                throw new CliException(ExitCodes.ARGUMENTS, "--base-url: " + e.getMessage());
            }
        }
        return settings;
    }

    private static LlmClient createClient(Args args, LlmSettings settings) {
        String llmKind = args.get("llm", "live").trim().toLowerCase(Locale.ROOT);
        if ("fake".equals(llmKind)) {
            Path responses = args.path("fake-responses", Path.of(DEFAULT_FAKE_RESPONSES));
            try {
                return new FakeLlmClient(responses);
            } catch (IOException e) {
                throw new CliException(ExitCodes.DATA,
                        "не удалось прочитать fake-responses " + responses + ": " + e.getMessage());
            }
        }
        if (!"live".equals(llmKind)) {
            throw new CliException(ExitCodes.ARGUMENTS,
                    "неизвестный --llm '" + llmKind + "': ожидался live или fake");
        }
        try {
            settings.requireApiKey();
        } catch (LlmException e) {
            throw new CliException(ExitCodes.MISSING_INPUT, e.getMessage());
        }
        return new DeepSeekClient(settings);
    }

    private static CliException llmFailure(LlmException error) {
        int exit = error.kind() == LlmException.Kind.CONFIG ? ExitCodes.MISSING_INPUT : ExitCodes.LLM;
        return new CliException(exit, error.getMessage());
    }

    private static void closeQuietly(AutoCloseable closeable) {
        if (closeable == null) {
            return;
        }
        try {
            closeable.close();
        } catch (Exception ignored) {
            // Closing must not mask the command result.
        }
    }

    private static String blankToNull(String value) {
        return value == null || value.isBlank() ? null : value.trim();
    }

    @Override
    public String usage() {
        return """
                eval — 10 вопросов × режимы rag/no-rag с одним retrieval и одной моделью

                  --questions FILE       набор вопросов (default questions.json)
                  --index s1|s2|PATH     готовый Lucene-индекс Day 21 (default: RAG_INDEX_DIR, data/index-s1)
                  --index-key KEY        ключ gold в questions.json (default: default_index набора)
                  --top-k N              чанков в retrieval/prompt, 5..20 (default 5)
                  --candidate-pool N     кандидатов на ветку BM25/kNN, >= top-k (default 50)
                  --rrf-k N              константа RRF (default 60)
                  --embedder NAME        bge-m3|hash-256|bm25 (hash-256 только с --allow-fixture-index)
                  --embedding-model PATH путь к bge-m3 (default EMBEDDING_MODEL_PATH)
                  --modes LIST           rag,no-rag (default оба)
                  --llm live|fake        live (default) или offline fake
                  --fake-responses FILE  JSONL fake-ответов (default testdata/synthetic/llm/responses.jsonl)
                  --model NAME           имя LLM-модели (default DEEPSEEK_MODEL, иначе deepseek-chat)
                  --base-url URL         OpenAI-совместимый base URL
                  --retrieval-only       только retrieval, без LLM и без ключа
                  --out-dir DIR          git-ignored evidence (default data/raw/experiment)
                  --experiment-id ID     id эксперимента (default basename out-dir)
                  --resume               не повторять успешно сохранённые пары qid+mode
                  --fixture-chunks FILE  offline: построить hash-256 fixture-индекс из chunks.jsonl
                  --allow-fixture-index  разрешить hash-256 fixture-индекс (только offline)

                Примеры:
                  mvn -q exec:java -Dexec.args="eval --questions questions.json --index s1 \\
                    --top-k 5 --modes rag,no-rag --llm live \\
                    --out-dir data/raw/experiment-live --resume"
                  mvn -q exec:java -Dexec.args="eval --questions testdata/synthetic/questions.synthetic.json \\
                    --fixture-chunks testdata/synthetic/chunks.jsonl --index-key fixture \\
                    --embedder hash-256 --allow-fixture-index --llm fake \\
                    --out-dir data/raw/synthetic-e2e"
                """;
    }
}
