package com.ilyalivingstone.aiadvent.day22.cli;

import com.ilyalivingstone.aiadvent.day22.llm.AskEvidence;
import com.ilyalivingstone.aiadvent.day22.llm.AskResult;
import com.ilyalivingstone.aiadvent.day22.llm.AskService;
import com.ilyalivingstone.aiadvent.day22.llm.DeepSeekClient;
import com.ilyalivingstone.aiadvent.day22.llm.FakeLlmClient;
import com.ilyalivingstone.aiadvent.day22.llm.LlmClient;
import com.ilyalivingstone.aiadvent.day22.llm.LlmException;
import com.ilyalivingstone.aiadvent.day22.llm.LlmSettings;
import com.ilyalivingstone.aiadvent.day22.llm.RagMode;
import com.ilyalivingstone.aiadvent.day22.retrieval.HybridRetriever;
import com.ilyalivingstone.aiadvent.day22.retrieval.RetrievalConfig;
import com.ilyalivingstone.aiadvent.day22.retrieval.RetrievalException;
import com.ilyalivingstone.aiadvent.day22.retrieval.Retriever;
import com.ilyalivingstone.aiadvent.day22.retrieval.RetrieverFactory;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.InvalidPathException;
import java.nio.file.Path;
import java.util.Locale;
import java.util.Set;

/**
 * Команда {@code ask}: один вопрос в одном режиме ({@code rag} или
 * {@code no-rag}) через одну модель.
 *
 * <p>NO_RAG не требует индекса и эмбеддера: в prompt уходит только вопрос.
 * RAG открывает готовый индекс Day 21 через {@link RetrieverFactory} и
 * передаёт top-k чанков в prompt. Raw prompt/answer/usage пишутся только в
 * git-ignored {@code data/} или {@code reports/raw/}; ключ в evidence не
 * попадает.</p>
 */
public final class AskCommand implements Command {

    public static final String DEFAULT_FAKE_RESPONSES = "testdata/synthetic/llm/responses.jsonl";

    private static final Set<String> VALUE_OPTIONS = Set.of(
            "index", "question", "question-id", "mode", "top-k", "candidate-pool", "rrf-k",
            "embedder", "embedding-model", "llm", "fake-responses", "model", "base-url", "out");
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
        String question = args.require("question");
        RagMode mode = parseMode(args.require("mode"));
        int topK = args.integer("top-k", RetrievalConfig.DEFAULT_TOP_K);
        if (topK < AskService.MIN_TOP_K || topK > AskService.MAX_TOP_K) {
            throw new CliException(ExitCodes.ARGUMENTS,
                    "--top-k должен быть в диапазоне 1.." + AskService.MAX_TOP_K + ", получено " + topK);
        }
        String questionId = blankToNull(args.get("question-id"));
        String llmKind = args.get("llm", "live").trim().toLowerCase(Locale.ROOT);
        LlmSettings settings = loadSettings(args);
        Path out = outPath(args);
        if (out != null) {
            requireRawEvidencePath(out);
        }

        LlmClient llm = createClient(args, settings, llmKind);
        Retriever retriever = null;
        try {
            if (mode == RagMode.RAG) {
                retriever = openRetriever(args, topK);
            }
            AskService service = new AskService(retriever, llm, settings);
            AskResult result;
            try {
                result = service.ask(question, questionId, mode, topK);
            } catch (LlmException e) {
                writeErrorEvidence(out, questionId, mode, settings, error -> exitCodeFor(error, llmKind), e);
                throw new CliException(exitCodeFor(e, llmKind), e.getMessage());
            } catch (IllegalArgumentException e) {
                throw new CliException(ExitCodes.ARGUMENTS,
                        "не удалось собрать prompt: " + e.getMessage());
            }
            if (out != null) {
                writeEvidence(out, result, settings);
            }
            printResult(result, out);
            return ExitCodes.SUCCESS;
        } finally {
            closeQuietly(retriever);
            closeQuietly(llm);
        }
    }

    private static RagMode parseMode(String raw) {
        try {
            return RagMode.parse(raw);
        } catch (IllegalArgumentException e) {
            throw new CliException(ExitCodes.ARGUMENTS, e.getMessage());
        }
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

    private static LlmClient createClient(Args args, LlmSettings settings, String llmKind) {
        if ("fake".equals(llmKind)) {
            String raw = args.get("fake-responses", DEFAULT_FAKE_RESPONSES);
            Path responses;
            try {
                responses = Path.of(raw);
            } catch (InvalidPathException e) {
                throw new CliException(ExitCodes.ARGUMENTS,
                        "некорректный путь --fake-responses: " + e.getMessage());
            }
            try {
                return new FakeLlmClient(responses);
            } catch (IOException e) {
                throw new CliException(ExitCodes.DATA,
                        "не удалось прочитать fake-responses " + raw + ": " + e.getMessage());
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

    private static HybridRetriever openRetriever(Args args, int topK) {
        Path indexDir = IndexPaths.resolve(args.get("index"));
        if (!Files.isDirectory(indexDir)) {
            throw new CliException(ExitCodes.MISSING_INPUT,
                    "нет каталога индекса: " + indexDir
                            + "; передайте готовый индекс Day 21 через --index PATH "
                            + "или скопируйте его в git-ignored data/index-s1");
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
        String embedder = args.get("embedder", RetrieverFactory.BGE_M3);
        boolean bm25Only = RetrieverFactory.BM25.equalsIgnoreCase(embedder.trim());
        boolean allowFixture = args.has("allow-fixture-index");
        RetrievalConfig config = new RetrievalConfig(topK, candidatePool, rrfK,
                true, !bm25Only, true, allowFixture);
        Path modelPath = embeddingModelPath(args);
        try {
            return RetrieverFactory.open(indexDir, embedder, modelPath, allowFixture, config);
        } catch (RetrievalException e) {
            throw new CliException(ExitCodes.of(e.kind()), e.getMessage());
        }
    }

    private static Path embeddingModelPath(Args args) {
        String raw = args.get("embedding-model");
        if (raw == null || raw.isBlank()) {
            raw = System.getenv(ModelOptions.ENV_MODEL_PATH);
        }
        if (raw == null || raw.isBlank()) {
            return null;
        }
        try {
            return Path.of(raw);
        } catch (InvalidPathException e) {
            throw new CliException(ExitCodes.ARGUMENTS,
                    "некорректный путь к модели эмбеддингов: " + e.getMessage());
        }
    }

    private static Path outPath(Args args) {
        String raw = args.get("out");
        if (raw == null || raw.isBlank()) {
            return null;
        }
        try {
            return Path.of(raw);
        } catch (InvalidPathException e) {
            throw new CliException(ExitCodes.ARGUMENTS, "некорректный путь --out: " + e.getMessage());
        }
    }

    /**
     * Raw prompts/answers must not be committed. Inside the project only
     * git-ignored evidence paths are accepted: anything under {@code data/},
     * {@code reports/raw/**} or {@code reports/*.raw.json[l]}; paths outside
     * the project (e.g. a test temp dir) are allowed.
     */
    static void requireRawEvidencePath(Path out) {
        Path absolute = out.toAbsolutePath().normalize();
        Path cwd = Path.of("").toAbsolutePath().normalize();
        if (!absolute.startsWith(cwd)) {
            return;
        }
        Path relative = cwd.relativize(absolute);
        String posix = relative.toString().replace('\\', '/');
        boolean data = posix.equals("data") || posix.startsWith("data/");
        boolean reportsRaw = posix.matches("reports/(.+?/)?raw/.+")
                || posix.matches("reports/[^/]+\\.raw\\.(json|jsonl)");
        if (!data && !reportsRaw) {
            throw new CliException(ExitCodes.ARGUMENTS,
                    "--out с prompt/ответом должен лежать в git-ignored data/ или reports/raw/, "
                            + "получено: " + relative);
        }
    }

    private static void writeEvidence(Path out, AskResult result, LlmSettings settings) {
        try {
            AskEvidence.write(out, result, settings);
        } catch (IOException e) {
            throw new CliException(ExitCodes.DATA,
                    "не удалось записать evidence " + SearchCommand.displayPath(out) + ": " + e.getMessage());
        }
    }

    private static void writeErrorEvidence(Path out, String questionId, RagMode mode,
                                           LlmSettings settings, java.util.function.ToIntFunction<LlmException> exitCode,
                                           LlmException error) {
        if (out == null) {
            return;
        }
        try {
            AskEvidence.writeError(out, questionId, mode, settings.model(), error);
        } catch (IOException e) {
            throw new CliException(exitCode.applyAsInt(error),
                    error.getMessage() + "; не удалось записать error evidence: " + e.getMessage());
        }
    }

    private static int exitCodeFor(LlmException error, String llmKind) {
        if (error.kind() == LlmException.Kind.CONFIG) {
            return ExitCodes.MISSING_INPUT;
        }
        if ("fake".equals(llmKind)) {
            // ARCHITECTURE §6: fake mode never uses exit code 4.
            return ExitCodes.DATA;
        }
        return ExitCodes.LLM;
    }

    private static void printResult(AskResult result, Path out) {
        System.out.printf(Locale.ROOT,
                "mode=%s model=%s llm=%s index=%s top_k=%d prompt_sha256=%s latency_ms=%d citations=%s%n",
                result.mode().cliValue(),
                result.model(),
                result.llmName(),
                result.indexId(),
                result.topK(),
                result.prompt().sha256(),
                result.response().latencyMs(),
                result.response().citedNumbers());
        System.out.println("answer:");
        System.out.println(result.response().hasAnswer() ? result.response().text() : "(пустой ответ)");
        if (out != null) {
            System.out.println("evidence: " + SearchCommand.displayPath(out));
        }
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
                ask — один вопрос в режиме rag или no-rag через одну модель

                  --question TEXT        вопрос (обязателен)
                  --mode rag|no-rag      режим (обязателен)
                  --question-id ID       id вопроса из questions.json (для fake/eval, опционально)
                  --index s1|s2|PATH     индекс Day 21 (default: RAG_INDEX_DIR, иначе data/index-s1)
                  --top-k N              чанков в RAG-prompt, 1..20 (default 5)
                  --candidate-pool N     кандидатов на ветку BM25/kNN, >= top-k (default 50)
                  --rrf-k N              константа RRF (default 60)
                  --embedder NAME        bge-m3|hash-256|bm25 (hash-256 только с --allow-fixture-index)
                  --embedding-model PATH путь к bge-m3 (default EMBEDDING_MODEL_PATH)
                  --allow-fixture-index  разрешить hash-256 fixture-индекс (offline)
                  --llm live|fake        live (default) или offline fake
                  --fake-responses FILE  JSONL для --llm fake (default testdata/synthetic/llm/responses.jsonl)
                  --model NAME           имя LLM-модели (default DEEPSEEK_MODEL, иначе deepseek-chat)
                  --base-url URL         OpenAI-совместимый base URL (default DEEPSEEK_BASE_URL)
                  --out FILE             raw evidence: только data/** или reports/raw/** (git-ignored)

                Ключ DEEPSEEK_API_KEY читается только из env и обязателен только для --llm live.
                NO_RAG не требует индекса и эмбеддера; RAG требует готовый индекс.

                Примеры:
                  mvn -q exec:java -Dexec.args="ask --mode no-rag --question '...' --llm live"
                  mvn -q exec:java -Dexec.args="ask --index s1 --mode rag --question '...' \\
                    --top-k 5 --llm live --out data/raw/ask.json"
                  mvn -q exec:java -Dexec.args="ask --index data/fixture --mode rag --question '...' \\
                    --embedder hash-256 --allow-fixture-index --llm fake --question-id s01 \\
                    --out data/raw/ask-fixture.json"
                """;
    }
}
