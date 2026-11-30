package com.ilyalivingstone.aiadvent.day21.index;

import com.ilyalivingstone.aiadvent.day21.cli.Args;
import com.ilyalivingstone.aiadvent.day21.cli.CliException;
import com.ilyalivingstone.aiadvent.day21.cli.Day21Command;
import com.ilyalivingstone.aiadvent.day21.embed.Embedder;
import com.ilyalivingstone.aiadvent.day21.embed.OnnxBgeM3Embedder;

import java.io.IOException;
import java.nio.file.Path;
import java.util.Locale;
import java.util.Set;

/**
 * CLI сборки Lucene-индекса и векторов bge-m3.
 *
 * <pre>
 * mvn -q exec:java -Dexec.args="index \
 *   --chunks data/s1-chunks.jsonl --index data/index-java-s1"
 * </pre>
 *
 * <p>Путь к модели берётся из {@code --model} или {@code EMBEDDING_MODEL_PATH};
 * donor JAR, {@code SUFLER_HOME} и абсолютные пути в коде не используются.
 * По умолчанию {@code maxTokens=512}, {@code batch=8}, размерность модели
 * (для bge-m3 — 1024) фиксируется в {@code index-meta.json}.</p>
 */
public final class IndexCommand implements Day21Command {

    private static final Set<String> VALUE_OPTIONS = Set.of(
            "chunks", "index", "cache", "model", "max-tokens", "batch", "threads");
    private static final Set<String> FLAG_OPTIONS = Set.of("help", "no-embeddings");

    @Override
    public int run(String[] args) {
        Args parsed = Args.parse(args, VALUE_OPTIONS, FLAG_OPTIONS);
        if (parsed.has("help")) {
            printUsage();
            return 0;
        }
        Path chunks = Path.of(parsed.require("chunks"));
        Path indexDir = Path.of(parsed.require("index"));
        Path cache = parsed.get("cache") == null ? IndexFiles.cache(indexDir) : Path.of(parsed.get("cache"));
        int maxTokens = parsed.integer("max-tokens", OnnxBgeM3Embedder.DEFAULT_MAX_TOKENS);
        int batch = parsed.integer("batch", OnnxBgeM3Embedder.DEFAULT_BATCH);
        int threads = parsed.integer("threads", 0);
        boolean embeddings = !parsed.has("no-embeddings");

        Embedder embedder = null;
        try {
            if (embeddings) {
                Path model = parsed.get("model") != null
                        ? Path.of(parsed.get("model"))
                        : OnnxBgeM3Embedder.modelPathFromEnv();
                if (model == null) {
                    throw new CliException(2, "model path is required: pass --model or set EMBEDDING_MODEL_PATH");
                }
                embedder = OnnxBgeM3Embedder.open(model, maxTokens, batch, threads);
                System.out.printf(Locale.ROOT, "[index] model=%s (%s, dim=%d, maxTokens=%d, batch=%d)%n",
                        model, embedder.name(), embedder.dim(), embedder.maxTokens(), embedder.batchSize());
            } else {
                System.out.println("[index] embeddings disabled (--no-embeddings): BM25 only");
            }
            System.out.println("[index] chunks: " + chunks);
            System.out.println("[index] lucene: " + indexDir);
            System.out.println("[index] cache:  " + (embeddings ? cache : "(none)"));

            int[] lastPercent = {-1};
            LuceneIndexBuilder.Result result = LuceneIndexBuilder.build(
                    chunks, indexDir, cache, embedder, (phase, done, total) -> {
                        if (total <= 0) {
                            return;
                        }
                        int percent = (int) (100L * done / total);
                        if (percent >= lastPercent[0] + 5 || done == total) {
                            lastPercent[0] = percent;
                            System.out.printf(Locale.ROOT, "[index] %s %d/%d (%d%%)%n",
                                    phase, done, total, percent);
                        }
                    });
            System.out.printf(Locale.ROOT,
                    "[index] done: chunks=%d, documents=%d, embedded=%d, fromCache=%d, dim=%d, embedder=%s, %d ms%n",
                    result.chunks(), result.indexedDocuments(), result.embedded(), result.fromCache(),
                    result.dim(), result.embedder() == null ? "BM25-only" : result.embedder(),
                    result.durationMs());
            System.out.println("[index] meta: " + IndexFiles.meta(indexDir));
            return 0;
        } catch (CliException e) {
            throw e;
        } catch (ChunkJsonlReader.ChunkFormatException e) {
            throw new CliException(4, "bad chunks JSONL: " + e.getMessage(), e);
        } catch (IOException e) {
            throw new CliException(4, "index build failed: " + e.getMessage(), e);
        } catch (IllegalArgumentException e) {
            throw new CliException(2, "invalid index/model configuration: " + e.getMessage(), e);
        } catch (RuntimeException e) {
            throw new CliException(4, "index build failed: " + e.getMessage(), e);
        } finally {
            if (embedder != null) {
                embedder.close();
            }
        }
    }

    private static void printUsage() {
        System.out.println("""
                index — Lucene index + bge-m3 embeddings for one chunks JSONL

                Options:
                  --chunks FILE        JSONL with day21 chunks (required)
                  --index DIR          target index directory (required)
                  --cache FILE         binary vectors cache (default: <index>/vectors.bin)
                  --model DIR|FILE     bge-m3 model directory or ONNX file
                                       (default: EMBEDDING_MODEL_PATH)
                  --max-tokens N       model token limit (default: 512)
                  --batch N            ONNX batch size (default: 8)
                  --threads N          ONNX intra-op threads (default: 0 = auto)
                  --no-embeddings      build BM25-only index (no vectors)
                  --help               this help

                Artifacts in <index>: index-meta.json, chunks.jsonl, vectors.bin.
                Exit codes: 0 ok, 2 arguments/model config, 4 data/index failure.
                """);
    }
}
