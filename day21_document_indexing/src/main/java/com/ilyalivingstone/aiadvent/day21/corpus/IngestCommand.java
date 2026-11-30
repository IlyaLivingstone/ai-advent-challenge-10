package com.ilyalivingstone.aiadvent.day21.corpus;

import com.ilyalivingstone.aiadvent.day21.cli.Args;
import com.ilyalivingstone.aiadvent.day21.cli.CliException;
import com.ilyalivingstone.aiadvent.day21.cli.Day21Command;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Set;

/**
 * CLI Java ingest.
 *
 * <pre>
 * ingest [--config config/corpus.json] [--transport-root DIR] [--rc-robot-root DIR]
 *        [--corpus-dir DIR] [--offline] [--clean] [--no-require-min]
 * </pre>
 *
 * <p>Exit codes: 0 — ok, 2 — конфигурация/источники, 3 — page-equivalent ниже
 * минимума, 4 — ошибка ingest/валидации.</p>
 */
public final class IngestCommand implements Day21Command {

    private static final Set<String> VALUE_OPTIONS = Set.of(
            "config", "transport-root", "rc-robot-root", "corpus-dir");
    private static final Set<String> FLAG_OPTIONS = Set.of(
            "offline", "clean", "no-require-min", "help");

    @Override
    public int run(String[] args) {
        Args parsed = Args.parse(args, VALUE_OPTIONS, FLAG_OPTIONS);
        if (parsed.has("help")) {
            printUsage();
            return 0;
        }
        Path projectDir = Path.of(System.getProperty("user.dir")).toAbsolutePath().normalize();
        Path configPath = parsed.path("config", Path.of("config", "corpus.json"));
        if (!configPath.isAbsolute()) {
            configPath = projectDir.resolve(configPath);
        }
        configPath = configPath.toAbsolutePath().normalize();
        if (!Files.isRegularFile(configPath)) {
            throw new CliException(2, "config is missing: " + configPath);
        }
        CorpusConfig config;
        try {
            config = CorpusConfigLoader.load(configPath);
        } catch (CorpusConfigException e) {
            throw new CliException(2, e.getMessage(), e);
        }
        CorpusIngestor.Options options = new CorpusIngestor.Options(
                projectDir,
                configPath,
                parsed.get("transport-root") == null ? null : Path.of(parsed.get("transport-root")),
                parsed.get("rc-robot-root") == null ? null : Path.of(parsed.get("rc-robot-root")),
                parsed.get("corpus-dir") == null ? null : Path.of(parsed.get("corpus-dir")),
                parsed.has("offline"),
                parsed.has("clean"),
                parsed.has("no-require-min"),
                true,
                System.out::println);
        try {
            CorpusIngestor.Result result = new CorpusIngestor(config, options).run();
            if (result.belowMinimum()) {
                return 3;
            }
            return 0;
        } catch (CorpusConfigException e) {
            throw new CliException(2, e.getMessage(), e);
        } catch (CorpusIngestException e) {
            throw new CliException(4, e.getMessage(), e);
        }
    }

    private static void printUsage() {
        System.out.println("""
                ingest — read-only sources -> normalized corpus + SHA-256 manifest

                Options:
                  --config FILE          corpus config (default: config/corpus.json)
                  --transport-root DIR   rc-robot-transport-srv root (fallback: RC_ROBOT_TRANSPORT_ROOT)
                  --rc-robot-root DIR    docs source root (fallback: RC_ROBOT_ROOT, then transport parent)
                  --corpus-dir DIR       output corpus dir; must stay inside the project dir
                  --offline              never download PDFs; reuse raw copies
                  --clean                remove the corpus dir before writing (keeps raw/ cache)
                  --no-require-min       do not fail when page-equivalent is below target_min
                  --help                 this help

                PDF text is extracted with Apache PDFBox (version pinned in pom.xml).
                """);
    }
}
