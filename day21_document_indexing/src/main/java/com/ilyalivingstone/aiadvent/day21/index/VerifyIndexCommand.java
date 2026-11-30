package com.ilyalivingstone.aiadvent.day21.index;

import com.ilyalivingstone.aiadvent.day21.cli.Args;
import com.ilyalivingstone.aiadvent.day21.cli.CliException;
import com.ilyalivingstone.aiadvent.day21.cli.Day21Command;

import java.io.IOException;
import java.nio.file.Path;
import java.util.Set;

/**
 * CLI независимой проверки индекса.
 *
 * <pre>
 * mvn -q exec:java -Dexec.args="verify-index \
 *   --index data/index-java-s1 --report data/index-java-s1/verify-report.json"
 * </pre>
 *
 * <p>Открывает Lucene заново и проверяет documents/vectors/metadata, не
 * полагаясь на donor {@code sufler info}. Exit codes: 0 ok, 3 проверка не
 * прошла, 4 индекс не читается.</p>
 */
public final class VerifyIndexCommand implements Day21Command {

    private static final Set<String> VALUE_OPTIONS = Set.of("index", "chunks", "report");
    private static final Set<String> FLAG_OPTIONS = Set.of("help", "require-export");

    @Override
    public int run(String[] args) {
        Args parsed = Args.parse(args, VALUE_OPTIONS, FLAG_OPTIONS);
        if (parsed.has("help")) {
            printUsage();
            return 0;
        }
        Path indexDir = Path.of(parsed.require("index"));
        Path chunks = parsed.get("chunks") == null ? null : Path.of(parsed.get("chunks"));
        Path reportFile = parsed.get("report") == null ? null : Path.of(parsed.get("report"));
        try {
            IndexVerifier.Report report = IndexVerifier.verify(indexDir, chunks, parsed.has("require-export"));
            for (IndexVerifier.Check check : report.checks()) {
                System.out.printf("[verify] %-28s %s  %s%n",
                        check.name(), check.passed() ? "ok  " : "FAIL", check.detail());
            }
            for (String warning : report.warnings()) {
                System.out.println("[verify] warning: " + warning);
            }
            for (String failure : report.failures()) {
                System.err.println("[verify] FAILED: " + failure);
            }
            System.out.printf("[verify] documents=%d chunks=%d dim=%d vectors.jsonl=%d%n",
                    report.documents(), report.chunks(), report.dim(), report.vectorsJsonlRecords());
            if (reportFile != null) {
                IndexVerifier.writeReport(report, reportFile);
                System.out.println("[verify] report: " + reportFile);
            }
            if (!report.ok()) {
                System.err.println("[verify] failed (" + report.failures().size() + " failure(s))");
                return 3;
            }
            System.out.println("[verify] ok");
            return 0;
        } catch (CliException e) {
            throw e;
        } catch (ChunkJsonlReader.ChunkFormatException e) {
            throw new CliException(4, "bad chunks JSONL: " + e.getMessage(), e);
        } catch (IOException e) {
            throw new CliException(4, "index verification failed: " + e.getMessage(), e);
        } catch (IllegalArgumentException e) {
            throw new CliException(2, "invalid verify arguments: " + e.getMessage(), e);
        } catch (RuntimeException e) {
            throw new CliException(4, "index verification failed: " + e.getMessage(), e);
        }
    }

    private static void printUsage() {
        System.out.println("""
                verify-index — reopen Lucene and verify documents/vectors/metadata

                Options:
                  --index DIR          index directory (required)
                  --chunks FILE        chunks JSONL (default: <index>/chunks.jsonl)
                  --report FILE        write machine-readable JSON report
                  --require-export     fail if vectors.jsonl is missing
                  --help               this help

                Exit codes: 0 ok, 2 arguments, 3 verification failures, 4 unreadable index.
                """);
    }
}
