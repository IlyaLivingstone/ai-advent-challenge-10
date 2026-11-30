package com.ilyalivingstone.aiadvent.day21.analysis;

import com.ilyalivingstone.aiadvent.day21.cli.Args;
import com.ilyalivingstone.aiadvent.day21.cli.CliException;
import com.ilyalivingstone.aiadvent.day21.cli.Day21Command;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

/**
 * CLI {@code add-meta}: метаданные source/title/file/section/chunk_id/
 * strategy/synthetic и точные offsets для S1/S2.
 *
 * <pre>
 * add-meta --strategy s1 --in data/s1-raw.jsonl --out data/s1-chunks.jsonl
 * add-meta --strategy s2 --in data/s2-raw.jsonl --out data/s2-chunks.jsonl
 * </pre>
 */
public final class AddMetaCommand implements Day21Command {

    private static final Set<String> VALUE_OPTIONS = Set.of("strategy", "in", "out", "manifest");

    @Override
    public int run(String[] args) {
        try {
            return execute(args);
        } catch (AnalysisException e) {
            throw new CliException(e.exitCode(), e.getMessage(), e);
        } catch (IOException e) {
            throw new CliException(4, "cannot write metadata: " + e.getMessage(), e);
        }
    }

    private int execute(String[] args) throws IOException {
        Args parsed = Args.parse(args, VALUE_OPTIONS, Set.of("help"));
        if (parsed.has("help")) {
            printUsage();
            return 0;
        }
        String strategy = normalizeStrategy(parsed.get("strategy", "s1"));
        Path manifestPath = resolve(parsed.get("manifest", "corpus/manifest.json"));
        if (!Files.isRegularFile(manifestPath)) {
            throw AnalysisException.config(
                    "manifest is missing: " + manifestPath + "; run ingest first");
        }
        Path input = resolve(parsed.get("in", defaultInput(strategy)));
        Path output = resolve(parsed.get("out", defaultOutput(strategy)));
        if (input.equals(output)) {
            throw AnalysisException.config(
                    "input and output must be different files (use a separate raw/chunks pair)");
        }
        if (output.equals(manifestPath)) {
            throw AnalysisException.config("output must not overwrite the corpus manifest");
        }
        if (!Files.isRegularFile(input)) {
            throw AnalysisException.config("input JSONL is missing: " + input);
        }
        CorpusModel corpus = CorpusModel.fromManifest(manifestPath);
        MetadataEnricher.Result result = MetadataEnricher.enrichFile(input, output, strategy, corpus);
        System.out.printf(Locale.ROOT,
                "[%s] chunks=%d exact=%d synthetic=%d files=%d chars=%d%n",
                strategy, result.chunks(), result.exact(), result.synthetic(),
                result.files(), result.chars());
        System.out.println("[" + strategy + "] sources=" + result.bySource());
        if (!result.syntheticKinds().isEmpty()) {
            System.out.println("[" + strategy + "] synthetic_kinds=" + result.syntheticKinds());
        }
        System.out.println("[out] " + output);
        return 0;
    }

    static String normalizeStrategy(String value) {
        return switch (value) {
            case "s1", "structured" -> "structured";
            case "s2", "fixed" -> "fixed";
            default -> throw AnalysisException.config("unsupported strategy '" + value + "'");
        };
    }

    private static String defaultInput(String strategy) {
        return "structured".equals(strategy) ? "data/s1-raw.jsonl" : "data/s2-raw.jsonl";
    }

    private static String defaultOutput(String strategy) {
        return "structured".equals(strategy) ? "data/s1-chunks.jsonl" : "data/s2-chunks.jsonl";
    }

    private static Path resolve(String value) {
        Path path = Path.of(value);
        return path.isAbsolute()
                ? path.normalize()
                : Path.of("").toAbsolutePath().resolve(path).normalize();
    }

    private static void printUsage() {
        System.out.println("""
                add-meta — add source/section/chunk_id/strategy/offsets metadata to chunk JSONL

                Options:
                  --strategy NAME   s1|structured or s2|fixed (default: s1)
                  --in FILE         raw JSONL (default: data/s1-raw.jsonl or data/s2-raw.jsonl)
                  --out FILE        output JSONL (default: data/s1-chunks.jsonl or data/s2-chunks.jsonl)
                  --manifest FILE   corpus manifest (default: corpus/manifest.json)
                  --help            this help
                """);
    }
}
