package com.ilyalivingstone.aiadvent.day21.analysis;

import com.ilyalivingstone.aiadvent.day21.cli.Args;
import com.ilyalivingstone.aiadvent.day21.cli.CliException;
import com.ilyalivingstone.aiadvent.day21.cli.Day21Command;

import java.io.IOException;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

/**
 * CLI {@code compare}: детерминированный S1 vs S2 отчёт.
 *
 * <pre>
 * compare --s1 data/s1-chunks.jsonl --s2 data/s2-chunks.jsonl --corpus corpus \
 *   --index-s1 data/index-s1 --index-s2 data/index-s2 --out comparison/
 * </pre>
 */
public final class CompareCommand implements Day21Command {

    private static final Set<String> VALUE_OPTIONS = Set.of(
            "s1", "s2", "corpus", "index-s1", "index-s2", "index-dir-s1", "index-dir-s2",
            "index1", "index2", "out", "histogram-edges", "semantic-threshold", "max-examples");

    /** Русские подписи типов разрывов; ключи остаются машинными (report.json/CSV). */
    private static final Map<String, String> BOUNDARY_LABELS = Map.of(
            "sentence", "разрыв предложения",
            "java_method", "разрыв Java-метода",
            "markdown_table", "разрыв таблицы",
            "markdown_list", "разрыв списка");

    @Override
    public int run(String[] args) {
        Args parsed = Args.parse(args, VALUE_OPTIONS, Set.of("help", "strict", "no-examples"));
        if (parsed.has("help")) {
            printUsage();
            return 0;
        }
        try {
            return execute(parsed);
        } catch (AnalysisException e) {
            throw new CliException(e.exitCode(), "compare: error: " + e.getMessage(), e);
        } catch (IOException e) {
            throw new CliException(2, "compare: error: " + e.getMessage(), e);
        }
    }

    private int execute(Args parsed) throws IOException {
        Path s1Path = Path.of(parsed.require("s1")).toAbsolutePath().normalize();
        Path s2Path = Path.of(parsed.require("s2")).toAbsolutePath().normalize();
        Path corpusDir = Path.of(parsed.require("corpus")).toAbsolutePath().normalize();
        Path outDir = Path.of(parsed.require("out")).toAbsolutePath().normalize();
        Path indexS1 = resolveOptional(first(parsed, "index-s1", "index-dir-s1", "index1"));
        Path indexS2 = resolveOptional(first(parsed, "index-s2", "index-dir-s2", "index2"));
        List<Integer> edges = parseEdges(parsed.get("histogram-edges",
                String.join(",", CompareEngine.DEFAULT_HISTOGRAM_EDGES.stream()
                        .map(String::valueOf).toList())));
        double threshold = parsed.get("semantic-threshold") == null
                ? CompareEngine.DEFAULT_SEMANTIC_THRESHOLD
                : parseDouble(parsed.get("semantic-threshold"));
        int maxExamples = parsed.integer("max-examples", 3);
        boolean noExamples = parsed.has("no-examples");
        boolean strict = parsed.has("strict");

        CompareEngine.ReportResult result = CompareEngine.compare(
                s1Path, s2Path, corpusDir, indexS1, indexS2, edges, threshold, strict);
        ReportRenderer.writeAll(outDir, result, maxExamples, !noExamples);

        Map<String, Object> s1 = result.s1().data();
        Map<String, Object> s2 = result.s2().data();
        printStrategy("S1", s1);
        printStrategy("S2", s2);
        for (Map<String, Object> strategy : List.of(s1, s2)) {
            String name = String.valueOf(strategy.get("name")).toUpperCase(Locale.ROOT);
            Map<String, Object> kinds = CompareEngine.getMap(strategy, "boundaries", "kinds");
            for (String kind : CompareEngine.BOUNDARY_KINDS) {
                Map<String, Object> values = CompareEngine.getMap(kinds, kind);
                System.out.println(name + " " + BOUNDARY_LABELS.getOrDefault(kind, kind) + ": "
                        + values.get("breaks") + "/" + values.get("eligible_boundaries") + " ("
                        + Metrics.formatPct(asDouble(values.get("rate"))) + ")");
            }
            Map<String, Object> loss = CompareEngine.getMap(strategy, "context_loss");
            System.out.println(name + " потеря контекста (текст): "
                    + Metrics.formatPct(asDouble(CompareEngine.getValue(loss, "text_loss", "ratio"))));
            System.out.println(name + " потеря контекста с метаданными: "
                    + Metrics.formatPct(asDouble(CompareEngine.getValue(loss, "effective_loss", "ratio"))));
        }
        Object corpusWarnings = CompareEngine.getValue(result.report(), "inputs", "corpus", "warnings");
        if (corpusWarnings instanceof List<?> list) {
            for (Object warning : list) {
                System.err.println("warning: " + warning);
            }
        }
        for (String warning : result.s1().warnings()) {
            System.err.println("warning: " + warning);
        }
        for (String warning : result.s2().warnings()) {
            System.err.println("warning: " + warning);
        }
        System.out.println("отчёт: " + AnalysisIo.displayPath(outDir.resolve("report.md")));
        System.out.println("отчёт JSON: " + AnalysisIo.displayPath(outDir.resolve("report.json")));
        System.out.println("аудит: " + AnalysisIo.displayPath(outDir.resolve("violations_audit.csv")));
        printGlossary();

        List<String> strictIssues = new ArrayList<>();
        strictIssues.addAll(result.s1().strictIssues());
        strictIssues.addAll(result.s2().strictIssues());
        if (strict && !strictIssues.isEmpty()) {
            for (String issue : strictIssues) {
                System.err.println("strict: " + issue);
            }
            System.err.println("strict validation failed (" + strictIssues.size() + " issue(s))");
            return 1;
        }
        return 0;
    }

    private static void printStrategy(String name, Map<String, Object> strategy) {
        Map<String, Object> counts = CompareEngine.getMap(strategy, "counts");
        Map<String, Object> codePoints = CompareEngine.getMap(strategy, "sizes", "code_points");
        Double coverage = asDouble(CompareEngine.getValue(strategy, "coverage", "coverage"));
        System.out.println(name + ": чанки=" + counts.get("records")
                + ", точные срезы=" + counts.get("aligned")
                + ", среднее=" + Metrics.formatNumber(codePoints.get("mean"))
                + ", p95=" + Metrics.formatNumber(codePoints.get("p95"))
                + ", покрытие=" + Metrics.formatCoveragePct(coverage));
    }

    /** Краткая расшифровка метрик для консоли; английские ключи — в скобках. */
    private static void printGlossary() {
        System.out.println();
        System.out.println("Что означают параметры:");
        System.out.println("  чанки (chunks) — число чанков в стратегии.");
        System.out.println("  точные срезы (aligned, exact) — чанки, чей текст совпал с непрерывным срезом исходника.");
        System.out.println("  среднее (mean) — средний размер чанка в code points.");
        System.out.println("  p95 — 95% чанков не длиннее этого значения (code points).");
        System.out.println("  покрытие (coverage) — доля символов исходников, покрытых точными срезами.");
        System.out.println("  перекрытие (overlap) — доля символов чанков, повторно покрывающих уже покрытое.");
        System.out.println("  разрыв предложения (sentence) — граница чанка прошла внутри предложения.");
        System.out.println("  разрыв Java-метода (java_method) — граница прошла внутри тела Java-метода.");
        System.out.println("  разрыв таблицы (markdown_table) — граница прошла внутри Markdown-таблицы.");
        System.out.println("  разрыв списка (markdown_list) — граница прошла внутри Markdown-списка.");
        System.out.println("  потеря контекста (текст; text context-loss) — чанк без заголовка, начала предложения или объявления.");
        System.out.println("  потеря контекста с метаданными (effective context-loss) — то же, но title/section/symbol/fqn её компенсируют.");
    }

    private static String first(Args parsed, String... names) {
        for (String name : names) {
            String value = parsed.get(name);
            if (value != null) {
                return value;
            }
        }
        return null;
    }

    private static Path resolveOptional(String value) {
        return value == null ? null : Path.of(value).toAbsolutePath().normalize();
    }

    private static double parseDouble(String value) {
        try {
            return Double.parseDouble(value);
        } catch (NumberFormatException e) {
            throw new CliException(2, "option --semantic-threshold must be a number: " + value);
        }
    }

    private static List<Integer> parseEdges(String value) {
        Set<Integer> edges = new LinkedHashSet<>();
        for (String part : value.split(",")) {
            String trimmed = part.strip();
            if (trimmed.isEmpty()) {
                continue;
            }
            try {
                edges.add(Integer.parseInt(trimmed));
            } catch (NumberFormatException e) {
                throw new CliException(2, "invalid histogram edge '" + part + "'");
            }
        }
        if (edges.isEmpty()) {
            throw new CliException(2, "--histogram-edges must contain at least one integer");
        }
        List<Integer> sorted = new ArrayList<>(new java.util.TreeSet<>(edges));
        return List.copyOf(sorted);
    }

    private static Double asDouble(Object value) {
        return value instanceof Number number ? number.doubleValue() : null;
    }

    private static void printUsage() {
        System.out.println("""
                compare — deterministic S1 vs S2 chunking comparison

                Options:
                  --s1 FILE              S1 chunks JSONL (structure-aware)
                  --s2 FILE              S2 chunks JSONL (fixed-size)
                  --corpus DIR           corpus directory with manifest.json
                  --index-s1 DIR         optional S1 index directory
                  --index-s2 DIR         optional S2 index directory
                  --out DIR              output directory (report.md/report.json/audit CSV)
                  --strict               fail on any alignment/index mismatch
                  --histogram-edges LIST comma-separated code-point edges
                  --semantic-threshold N cosine threshold (default 0.55)
                  --max-examples N       examples per kind per strategy (default 3)
                  --no-examples          do not write local examples
                  --help                 this help
                """);
    }
}
