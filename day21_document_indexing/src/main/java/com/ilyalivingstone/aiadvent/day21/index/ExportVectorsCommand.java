package com.ilyalivingstone.aiadvent.day21.index;

import com.ilyalivingstone.aiadvent.day21.cli.Args;
import com.ilyalivingstone.aiadvent.day21.cli.CliException;
import com.ilyalivingstone.aiadvent.day21.cli.Day21Command;

import java.io.IOException;
import java.nio.file.Path;
import java.util.Set;

/**
 * CLI детерминированного экспорта векторов в {@code vectors.jsonl}.
 *
 * <pre>
 * mvn -q exec:java -Dexec.args="export-vectors \
 *   --index data/index-java-s1 --strict"
 * </pre>
 *
 * <p>Векторы читаются из Lucene, сверяются с {@code vectors.bin} и чанками;
 * {@code vectors-diagnostics.json} пишется рядом с экспортом. Strict-режим
 * возвращает 3 при любом расхождении.</p>
 */
public final class ExportVectorsCommand implements Day21Command {

    private static final Set<String> VALUE_OPTIONS = Set.of("index", "chunks", "out", "diagnostics", "sort");
    private static final Set<String> FLAG_OPTIONS = Set.of("help", "strict", "include-unmatched");

    @Override
    public int run(String[] args) {
        Args parsed = Args.parse(args, VALUE_OPTIONS, FLAG_OPTIONS);
        if (parsed.has("help")) {
            printUsage();
            return 0;
        }
        Path indexDir = Path.of(parsed.require("index"));
        Path chunks = parsed.get("chunks") == null ? null : Path.of(parsed.get("chunks"));
        Path out = parsed.get("out") == null ? null : Path.of(parsed.get("out"));
        Path diagnostics = parsed.get("diagnostics") == null ? null : Path.of(parsed.get("diagnostics"));
        try {
            VectorExporter.Result result = VectorExporter.export(new VectorExporter.Options(
                    indexDir, chunks, out, diagnostics,
                    parsed.has("strict"), parsed.has("include-unmatched"), parsed.get("sort", "chunks")));
            for (String issue : result.strictIssues()) {
                System.err.println("[export-vectors] strict: " + issue);
            }
            for (String warning : result.warnings()) {
                System.err.println("[export-vectors] warning: " + warning);
            }
            System.out.printf("[export-vectors] records=%d, dim=%d, sha256=%s%n",
                    result.records(), result.dim(), result.sha256());
            System.out.println("[export-vectors] out: " + result.out());
            System.out.println("[export-vectors] diagnostics: " + result.diagnostics());
            if (parsed.has("strict") && !result.strictIssues().isEmpty()) {
                System.err.println("[export-vectors] strict validation failed ("
                        + result.strictIssues().size() + " issue(s))");
                return 3;
            }
            return 0;
        } catch (CliException e) {
            throw e;
        } catch (ChunkJsonlReader.ChunkFormatException e) {
            throw new CliException(4, "bad chunks JSONL: " + e.getMessage(), e);
        } catch (IOException e) {
            throw new CliException(4, "vector export failed: " + e.getMessage(), e);
        } catch (IllegalArgumentException e) {
            throw new CliException(2, "invalid export arguments: " + e.getMessage(), e);
        } catch (RuntimeException e) {
            throw new CliException(4, "vector export failed: " + e.getMessage(), e);
        }
    }

    private static void printUsage() {
        System.out.println("""
                export-vectors — deterministic vectors.jsonl + diagnostics from Lucene

                Options:
                  --index DIR          index directory (required)
                  --chunks FILE        chunks JSONL (default: <index>/chunks.jsonl)
                  --out FILE           vectors JSONL (default: <index>/vectors.jsonl)
                  --diagnostics FILE   diagnostics JSON (default: <index>/vectors-diagnostics.json)
                  --sort chunks|id     export order (default: chunks)
                  --include-unmatched  also export cache-only vectors
                  --strict             fail (exit 3) on any mismatch
                  --help               this help

                Line format: {"chunk_id":"...","dim":1024,"vector":[...]}
                Exit codes: 0 ok, 2 arguments, 3 strict mismatch, 4 data error.
                """);
    }
}
