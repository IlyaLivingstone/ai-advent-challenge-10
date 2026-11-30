package com.ilyalivingstone.aiadvent.day21;

import com.ilyalivingstone.aiadvent.day21.cli.CliException;
import com.ilyalivingstone.aiadvent.day21.cli.Day21Command;

import java.lang.reflect.InvocationTargetException;
import java.util.LinkedHashMap;
import java.util.Map;

/**
 * Единая точка входа самодостаточного Java-проекта дня 21.
 *
 * <pre>
 * mvn -q exec:java -Dexec.args="ingest --offline"
 * mvn -q exec:java -Dexec.args="chunk-structured --manifest corpus/manifest.json --out data/s1-raw.jsonl"
 * </pre>
 *
 * <p>Команды {@code index}, {@code export-vectors}, {@code verify-index},
 * {@code chunk-fixed}, {@code add-meta}, {@code validate}, {@code compare}
 * реализуются последующими задачами; их имена классов зафиксированы в
 * {@code docs/JAVA_API.md}, поэтому регистрацию здесь менять не нужно.</p>
 */
public final class Day21Cli {

    private static final Map<String, Command> COMMANDS = new LinkedHashMap<>();

    static {
        COMMANDS.put("ingest", new Command(
                "corpus.IngestCommand",
                "ingest: read-only sources -> normalized corpus + manifest.json (PDF via PDFBox)"));
        COMMANDS.put("chunk-structured", new Command(
                "chunk.ChunkCommand",
                "chunk-structured: structure-aware Markdown/Java/BPMN/PlantUML chunks -> JSONL"));
        COMMANDS.put("chunk-fixed", new Command(
                "analysis.FixedChunkCommand",
                "chunk-fixed: fixed-size 1000/200 chunks with code-point offsets -> JSONL"));
        COMMANDS.put("add-meta", new Command(
                "analysis.AddMetaCommand",
                "add-meta: source/section/chunk_id/strategy/offsets metadata for S1/S2 JSONL"));
        COMMANDS.put("validate", new Command(
                "analysis.ValidateCommand",
                "validate: JSONL/metadata/same-files/exact-slice checks"));
        COMMANDS.put("compare", new Command(
                "analysis.CompareCommand",
                "compare: S1 vs S2 report, metrics and violations audit"));
        COMMANDS.put("index", new Command(
                "index.IndexCommand",
                "index: Lucene index + bge-m3 embeddings for one JSONL"));
        COMMANDS.put("export-vectors", new Command(
                "index.ExportVectorsCommand",
                "export-vectors: deterministic vectors.jsonl + diagnostics"));
        COMMANDS.put("verify-index", new Command(
                "index.VerifyIndexCommand",
                "verify-index: reopen Lucene and verify documents/vectors/metadata"));
    }

    private Day21Cli() {
    }

    public static void main(String[] args) {
        int code = run(args);
        if (code != 0) {
            System.exit(code);
        }
    }

    /** Выполняет CLI и возвращает код; удобно для JUnit без {@code System.exit}. */
    public static int run(String[] args) {
        if (args.length == 0 || args[0].equals("--help") || args[0].equals("-h")) {
            printUsage();
            return 0;
        }
        String name = args[0];
        Command command = COMMANDS.get(name);
        if (command == null) {
            System.err.println("[day21] unknown command: " + name);
            printUsage();
            return 2;
        }
        String[] rest = java.util.Arrays.copyOfRange(args, 1, args.length);
        try {
            Day21Command instance = instantiate(command.className());
            return instance.run(rest);
        } catch (ClassNotFoundException e) {
            System.err.println("[day21] command '" + name + "' is assigned to a later task and "
                    + "is not implemented yet (" + command.className() + ")");
            return 2;
        } catch (CliException e) {
            System.err.println("[day21] " + e.getMessage());
            return e.exitCode();
        } catch (Exception e) {
            Throwable cause = e instanceof InvocationTargetException && e.getCause() != null
                    ? e.getCause() : e;
            if (cause instanceof CliException cli) {
                System.err.println("[day21] " + cli.getMessage());
                return cli.exitCode();
            }
            System.err.println("[day21] " + name + " failed: " + cause.getMessage());
            return 1;
        }
    }

    private static Day21Command instantiate(String className)
            throws ClassNotFoundException, NoSuchMethodException, InvocationTargetException,
            InstantiationException, IllegalAccessException {
        String fqcn = "com.ilyalivingstone.aiadvent.day21." + className;
        Class<?> type = Class.forName(fqcn);
        if (!Day21Command.class.isAssignableFrom(type)) {
            throw new IllegalStateException(fqcn + " does not implement Day21Command");
        }
        return (Day21Command) type.getDeclaredConstructor().newInstance();
    }

    private static void printUsage() {
        System.out.println("Day 21 self-contained Java pipeline");
        System.out.println();
        System.out.println("Usage: mvn -q exec:java -Dexec.args=\"<command> [options]\"");
        System.out.println();
        System.out.println("Commands:");
        for (Map.Entry<String, Command> entry : COMMANDS.entrySet()) {
            System.out.printf("  %-16s %s%n", entry.getKey(), entry.getValue().description());
        }
        System.out.println();
        System.out.println("Common options: --help");
    }

    private record Command(String className, String description) {
    }
}
