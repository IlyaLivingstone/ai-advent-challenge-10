package com.ilyalivingstone.aiadvent.day21.analysis;

import com.ilyalivingstone.aiadvent.day21.cli.Args;
import com.ilyalivingstone.aiadvent.day21.cli.CliException;
import com.ilyalivingstone.aiadvent.day21.cli.Day21Command;
import com.ilyalivingstone.aiadvent.day21.io.JsonlWriter;
import com.ilyalivingstone.aiadvent.day21.model.Chunk;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;

/**
 * CLI {@code chunk-fixed}: fixed-size нарезка корпуса (S2).
 *
 * <pre>
 * chunk-fixed --config config/fixed.json --manifest corpus/manifest.json --out data/s2-raw.jsonl
 * chunk-fixed --config config/fixed.json --window 1000 --overlap 200 --no-align
 * </pre>
 */
public final class FixedChunkCommand implements Day21Command {

    private static final Set<String> VALUE_OPTIONS = Set.of(
            "config", "manifest", "out", "window", "overlap");

    @Override
    public int run(String[] args) {
        try {
            return execute(args);
        } catch (AnalysisException e) {
            throw new CliException(e.exitCode(), e.getMessage(), e);
        } catch (IOException e) {
            throw new CliException(4, "cannot write fixed chunks: " + e.getMessage(), e);
        }
    }

    private int execute(String[] args) throws IOException {
        Args parsed = Args.parse(args, VALUE_OPTIONS, Set.of("help", "no-align"));
        if (parsed.has("help")) {
            printUsage();
            return 0;
        }
        Path configPath = resolve(parsed.get("config", "config/fixed.json"));
        FixedChunker.FileConfig fileConfig = FixedChunker.readConfig(configPath);
        FixedChunker.Config config = applyOverrides(fileConfig.config(), parsed);

        Path manifestPath = resolve(parsed.get("manifest", fileConfig.manifest()));
        if (!Files.isRegularFile(manifestPath)) {
            throw AnalysisException.config(
                    "manifest is missing: " + manifestPath + "; run ingest first");
        }
        Path output = resolve(parsed.get("out", fileConfig.output()));
        if (output.equals(manifestPath)) {
            throw AnalysisException.config("output must not overwrite the corpus manifest");
        }

        CorpusModel corpus = CorpusModel.fromManifest(manifestPath);
        List<String> missing = new ArrayList<>();
        for (String path : corpus.sortedDeclaredPaths()) {
            if (corpus.document(path) == null) {
                missing.add(path);
            }
        }
        if (!missing.isEmpty()) {
            throw AnalysisException.data("cannot read corpus document(s): " + String.join(", ", missing));
        }

        List<Chunk> chunks = new ArrayList<>();
        for (CorpusModel.Document document : corpus.documents()) {
            chunks.addAll(FixedChunker.chunkDocument(document, config));
        }
        if (chunks.isEmpty()) {
            throw AnalysisException.data("the chunker produced no chunks");
        }
        Set<String> ids = new HashSet<>();
        for (Chunk chunk : chunks) {
            if (!ids.add(chunk.id())) {
                throw AnalysisException.data("duplicate chunk ids produced; the corpus is inconsistent");
            }
        }

        Path temporary = output.resolveSibling(output.getFileName() + ".tmp");
        try (JsonlWriter writer = new JsonlWriter(temporary)) {
            for (Chunk chunk : chunks) {
                writer.write(chunk);
            }
        }
        Files.createDirectories(output.toAbsolutePath().getParent());
        Files.move(temporary, output, java.nio.file.StandardCopyOption.REPLACE_EXISTING);

        Set<String> covered = new HashSet<>();
        List<Integer> chars = new ArrayList<>();
        int links = 0;
        for (Chunk chunk : chunks) {
            covered.add(chunk.path());
            chars.add(chunk.chars());
            if (chunk.startChar() != null && chunk.startChar() > 0) {
                links++;
            }
        }
        long total = chars.stream().mapToLong(Integer::longValue).sum();
        int min = chars.stream().mapToInt(Integer::intValue).min().orElse(0);
        int max = chars.stream().mapToInt(Integer::intValue).max().orElse(0);
        System.out.printf(Locale.ROOT,
                "[fixed] documents=%d chunks=%d window=%d overlap=%d align=%s%n",
                covered.size(), chunks.size(), config.windowChars(), config.overlapChars(),
                config.newlineAlignment() ? "newline" : "off");
        System.out.printf(Locale.ROOT,
                "[fixed] chars utf-16: total=%d mean=%.1f min=%d max=%d; window-links=%d synthetic=0%n",
                total, (double) total / chunks.size(), min, max, links);
        System.out.println("[out] " + output);
        return 0;
    }

    private static FixedChunker.Config applyOverrides(FixedChunker.Config base, Args parsed) {
        int window = parsed.get("window") == null ? base.windowChars() : parsed.integer("window", 0);
        int overlap = parsed.get("overlap") == null ? base.overlapChars() : parsed.integer("overlap", 0);
        boolean align = !parsed.has("no-align") && base.newlineAlignment();
        return new FixedChunker.Config(window, overlap, align, base.newlineAlignmentFraction());
    }

    private static Path resolve(String value) {
        Path path = Path.of(value);
        return path.isAbsolute()
                ? path.normalize()
                : Path.of("").toAbsolutePath().resolve(path).normalize();
    }

    private static void printUsage() {
        System.out.println("""
                chunk-fixed — fixed-size chunking (1000 code points, 200 overlap, newline-aligned)

                Options:
                  --config FILE      fixed-chunking config (default: config/fixed.json)
                  --manifest FILE    corpus manifest (default: config.corpus.manifest)
                  --out FILE         JSONL output (default: config.output)
                  --window N         override window_chars
                  --overlap N        override overlap_chars
                  --no-align         never align window ends to newlines
                  --help             this help
                """);
    }
}
