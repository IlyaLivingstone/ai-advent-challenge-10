package com.ilyalivingstone.aiadvent.day21.analysis;

import com.ilyalivingstone.aiadvent.day21.cli.Args;
import com.ilyalivingstone.aiadvent.day21.cli.CliException;
import com.ilyalivingstone.aiadvent.day21.cli.Day21Command;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Locale;
import java.util.Set;

/**
 * CLI {@code validate}: проверка JSONL нарезки против контракта корпуса.
 *
 * <pre>
 * validate data/s2-chunks.jsonl --manifest corpus/manifest.json --same-files data/s1-chunks.jsonl
 * </pre>
 */
public final class ValidateCommand implements Day21Command {

    private static final Set<String> VALUE_OPTIONS = Set.of("manifest", "config", "same-files");

    @Override
    public int run(String[] args) {
        try {
            return execute(args);
        } catch (AnalysisException e) {
            throw new CliException(e.exitCode(), e.getMessage(), e);
        } catch (IOException e) {
            throw new CliException(2, e.getMessage(), e);
        }
    }

    private int execute(String[] args) throws IOException {
        Args parsed = Args.parse(args, VALUE_OPTIONS, Set.of("help", "json"));
        if (parsed.has("help")) {
            printUsage();
            return 0;
        }
        List<String> positional = parsed.positional();
        String chunksValue = positional.isEmpty() ? "data/s1-chunks.jsonl" : positional.get(0);
        Path chunksPath = resolve(chunksValue);
        Path manifestPath = resolve(parsed.get("manifest", "corpus/manifest.json"));
        Path configPath = resolve(parsed.get("config", "config/corpus.json"));
        Path sameFiles = parsed.get("same-files") == null
                ? null : resolve(parsed.get("same-files"));
        if (!Files.isRegularFile(chunksPath)) {
            throw AnalysisException.config("chunk file is missing: " + chunksPath);
        }
        if (!Files.isRegularFile(manifestPath)) {
            throw AnalysisException.config("manifest is missing: " + manifestPath);
        }
        if (sameFiles != null && !Files.isRegularFile(sameFiles)) {
            throw AnalysisException.config("--same-files file is missing: " + sameFiles);
        }
        CorpusModel corpus = CorpusModel.fromManifest(manifestPath);
        List<String> excludes = CourseValidator.loadExcludes(configPath, parsed.get("config") != null);
        CourseValidator.Summary summary = CourseValidator.validate(
                chunksPath, corpus, excludes, sameFiles);
        if (parsed.has("json")) {
            System.out.println(AnalysisIo.MAPPER.writeValueAsString(summary.toMap()));
        } else {
            printSummary(summary);
        }
        return summary.errors().isEmpty() ? 0 : 1;
    }

    public static void printSummary(CourseValidator.Summary summary) {
        System.out.println("[validate] file=" + summary.file());
        System.out.println("[validate] chunks=" + summary.chunks()
                + " unique_ids=" + summary.uniqueIds()
                + " files=" + summary.files() + "/" + summary.corpusFiles()
                + " strategies=" + summary.strategies());
        System.out.println("[validate] sources=" + summary.sources()
                + " synthetic=" + summary.synthetic() + " exact=" + summary.exact());
        System.out.printf(Locale.ROOT, "[validate] chars utf-16: total=%d mean=%.1f min=%d max=%d%n",
                summary.charsTotal(), summary.charsMean(), summary.charsMin(), summary.charsMax());
        for (String error : summary.errors()) {
            System.out.println("[error] " + error);
        }
        if (summary.errors().isEmpty()) {
            System.out.println("[ok] all checks passed");
        } else {
            System.out.println("[fail] errors=" + summary.errors().size());
        }
    }

    private static Path resolve(String value) {
        Path path = Path.of(value);
        return path.isAbsolute()
                ? path.normalize()
                : Path.of("").toAbsolutePath().resolve(path).normalize();
    }

    private static void printUsage() {
        System.out.println("""
                validate — validate Day 21 chunk JSONL against corpus/manifest.json

                Usage: validate <chunks.jsonl> [options]

                Options:
                  --manifest FILE    corpus manifest (default: corpus/manifest.json)
                  --config FILE      corpus config with exclude patterns (default: config/corpus.json)
                  --same-files FILE  another JSONL; require the same set of corpus file paths
                  --json             print the validation summary as JSON
                  --help             this help
                """);
    }
}
