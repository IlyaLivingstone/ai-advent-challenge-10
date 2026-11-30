package com.ilyalivingstone.aiadvent.day21.chunk;

import com.ilyalivingstone.aiadvent.day21.cli.Args;
import com.ilyalivingstone.aiadvent.day21.cli.CliException;
import com.ilyalivingstone.aiadvent.day21.cli.Day21Command;
import com.ilyalivingstone.aiadvent.day21.io.JsonlWriter;
import com.ilyalivingstone.aiadvent.day21.model.Chunk;
import com.ilyalivingstone.aiadvent.day21.scan.CourseCorpusScanner;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Set;

/**
 * CLI structure-aware нарезки.
 *
 * <pre>
 * chunk-structured --manifest corpus/manifest.json --out data/s1-raw.jsonl
 * chunk-structured --unit path/to/course-corpus --out data/s1-raw.jsonl
 * chunk-structured --corpus corpus --out data/s1-raw.jsonl
 * </pre>
 */
public final class ChunkCommand implements Day21Command {

    private static final Set<String> VALUE_OPTIONS = Set.of(
            "manifest", "unit", "corpus", "out", "max-doc-chars", "max-code-lines", "max-code-chars");

    @Override
    public int run(String[] args) {
        Args parsed = Args.parse(args, VALUE_OPTIONS, Set.of("help"));
        if (parsed.has("help")) {
            printUsage();
            return 0;
        }
        if (parsed.get("manifest") != null && parsed.get("unit") != null) {
            throw new CliException(2, "use either --manifest or --unit, not both");
        }
        if (parsed.get("manifest") != null && parsed.get("corpus") != null) {
            throw new CliException(2, "use either --manifest or --corpus, not both");
        }
        CourseCorpusScanner.Result scan;
        try {
            if (parsed.get("manifest") != null) {
                scan = CourseCorpusScanner.scanManifest(Path.of(parsed.require("manifest")));
            } else if (parsed.get("unit") != null) {
                scan = CourseCorpusScanner.scanTree(Path.of(parsed.require("unit")));
            } else if (parsed.get("corpus") != null) {
                scan = CourseCorpusScanner.scan(Path.of(parsed.require("corpus")));
            } else {
                Path defaultUnit = Path.of("corpus", "rc-robot", "course-corpus");
                if (!Files.isDirectory(defaultUnit)) {
                    throw new CliException(2, "corpus is not found; pass --manifest, --unit or --corpus");
                }
                scan = CourseCorpusScanner.scanTree(defaultUnit);
            }
        } catch (java.io.IOException e) {
            throw new CliException(4, e.getMessage(), e);
        }

        Path out = Path.of(parsed.get("out", "data/s1-raw.jsonl"));
        StructureAwareChunker chunker = new StructureAwareChunker(
                parsed.integer("max-doc-chars", 3000),
                parsed.integer("max-code-lines", 160),
                parsed.integer("max-code-chars", 8000));
        try {
            List<Chunk> chunks = chunker.chunkAll(scan.unit(), scan.files());
            long synthetic = chunks.stream().filter(Chunk::synthetic).count();
            if (chunks.isEmpty()) {
                throw new CliException(4, "no chunks produced for " + scan.root());
            }
            try (JsonlWriter writer = new JsonlWriter(out)) {
                for (Chunk chunk : chunks) {
                    writer.write(chunk);
                }
            }
            for (String warning : scan.warnings()) {
                System.out.println("[warn] " + warning);
            }
            System.out.printf("[structured] unit=%s files=%d chunks=%d synthetic=%d out=%s%n",
                    scan.unit(), scan.files().size(), chunks.size(), synthetic, out);
            return 0;
        } catch (java.io.IOException e) {
            throw new CliException(4, "cannot write chunks: " + e.getMessage(), e);
        }
    }

    private static void printUsage() {
        System.out.println("""
                chunk-structured — structure-aware chunking (Markdown H1-H3, Java AST, BPMN, PlantUML)

                Options:
                  --manifest FILE      corpus/manifest.json (documents and titles from manifest)
                  --unit DIR           plain corpus unit directory (generic tree scan)
                  --corpus DIR|FILE    directory or manifest; auto-detected
                  --out FILE           JSONL output (default: data/s1-raw.jsonl)
                  --max-doc-chars N    soft Markdown chunk limit (default: 3000)
                  --max-code-lines N   Java method window in lines (default: 160)
                  --max-code-chars N   Java class summary limit (default: 8000)
                  --help               this help
                """);
    }
}
