package com.ilyalivingstone.aiadvent.day21.analysis;

import com.fasterxml.jackson.databind.JsonNode;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.TreeMap;
import java.util.TreeSet;

/**
 * Рендеринг отчёта сравнения: report.md, violations_audit.csv и локальные
 * git-ignored examples. Приватный текст исходников пишется только в examples.
 */
public final class ReportRenderer {

    private ReportRenderer() {
    }

    public static void writeAll(Path outDir, CompareEngine.ReportResult result,
                                int maxExamples, boolean writeExamples) throws IOException {
        Files.createDirectories(outDir);
        AnalysisIo.writeJsonAtomic(outDir.resolve("report.json"),
                FixedChunker.MAPPER.valueToTree(result.report()));
        AnalysisIo.writeAtomic(outDir.resolve("report.md"), renderMarkdown(result.report()));
        writeAuditCsv(outDir.resolve("violations_audit.csv"), result.s1(), result.s2());
        if (writeExamples) {
            writeExamples(outDir.resolve("examples"), result.s1(), result.s2(), Math.max(0, maxExamples));
        }
    }

    // ------------------------------------------------------------------
    // Markdown
    // ------------------------------------------------------------------

    public static String renderMarkdown(Map<String, Object> report) {
        Map<String, Object> s1 = CompareEngine.getMap(report, "strategies", "s1");
        Map<String, Object> s2 = CompareEngine.getMap(report, "strategies", "s2");
        Map<String, Object> comparison = CompareEngine.getMap(report, "comparison");
        List<String> lines = new ArrayList<>();
        lines.add("# Сравнение стратегий нарезки: S1 structure-aware vs S2 fixed-size");
        lines.add("");
        lines.add("Детерминированный отчёт Java-реализации (`analysis.CompareCommand`): размеры чанков, "
                + "покрытие/дублирование, разрывы предложений, Java-методов, Markdown-таблиц и списков, "
                + "потери контекста. Все числа получены из входных JSONL и исходников корпуса; формулы "
                + "и эвристики перечислены ниже.");
        lines.add("");
        lines.add("## 1. Входы и параметры");
        lines.add("");
        lines.add("| Вход | Значение |");
        lines.add("|---|---|");
        Map<String, Object> inputs = CompareEngine.getMap(report, "inputs");
        Map<String, Object> corpusInput = CompareEngine.getMap(inputs, "corpus");
        lines.add("| Корпус | `" + corpusInput.get("root") + "` |");
        lines.add("| Manifest SHA-256 | `" + orDash(corpusInput.get("manifest_sha256")) + "` |");
        lines.add("| Документов в корпусе | " + corpusInput.get("documents") + " |");
        lines.add("| Символов в источнике (`source_chars`, включая PDF page markers) | "
                + corpusInput.get("source_chars") + " |");
        lines.add("| Символов в manifest (`totals.chars`, без page markers) | "
                + orDash(corpusInput.get("manifest_chars")) + " |");
        lines.add("| Символов в PDF page markers (" + corpusInput.get("page_markers")
                + " строк `<!-- page: N -->` с LF) | " + corpusInput.get("page_marker_chars") + " |");
        Map<String, Object> s1Inputs = CompareEngine.getMap(inputs, "s1");
        Map<String, Object> s2Inputs = CompareEngine.getMap(inputs, "s2");
        lines.add("| S1 chunks | `" + s1Inputs.get("chunks") + "` (sha256 `"
                + shortHash(s1Inputs.get("chunks_sha256")) + "`) |");
        lines.add("| S2 chunks | `" + s2Inputs.get("chunks") + "` (sha256 `"
                + shortHash(s2Inputs.get("chunks_sha256")) + "`) |");
        lines.add("| S1 index | `" + orDash(inputs.get("index_s1")) + "` |");
        lines.add("| S2 index | `" + orDash(inputs.get("index_s2")) + "` |");
        lines.add("");
        lines.add("### Формулы");
        lines.add("");
        lines.add("- **P95 (nearest-rank)**: `sorted[ceil(0.95 * n) - 1]`, ранг зажат в `[1, n]`.");
        lines.add("- **Размеры**: code points (`len(text)`) и UTF-16 code units (astral-символ = 2) "
                + "считаются независимо.");
        lines.add("- **Покрытие**: объединение точных символьных интервалов исходника для aligned-чанков; "
                + "`overlap = Σчанки − объединение`.");
        lines.add("- **Разрывы**: одинаковые offset-границы перекрывающихся чанков дедуплицируются; "
                + "доля = разрывы / применимые границы.");
        lines.add("- **Context-loss**: отдельно «только текст» и «текст + метаданные» (см. §5).");
        lines.add("");

        lines.add("## 2. Размеры чанков");
        lines.add("");
        lines.add("| Метрика | S1 | S2 | Δ (S2−S1) |");
        lines.add("|---|---|---|---|");
        Map<String, Object> s1Sizes = CompareEngine.getMap(s1, "sizes");
        Map<String, Object> s2Sizes = CompareEngine.getMap(s2, "sizes");
        for (String[] item : new String[][]{
                {"count", "Количество чанков"}, {"mean", "Средний размер"},
                {"median", "Медиана"}, {"min", "Минимум"}, {"max", "Максимум"},
                {"p95", "P95 nearest-rank"}}) {
            lines.add(metricRow(item[1] + ", code points",
                    CompareEngine.getMap(s1Sizes, "code_points"),
                    CompareEngine.getMap(s2Sizes, "code_points"), item[0], false, false));
        }
        lines.add("");
        lines.add("| Метрика UTF-16 | S1 | S2 | Δ (S2−S1) |");
        lines.add("|---|---|---|---|");
        for (String[] item : new String[][]{
                {"count", "Количество чанков"}, {"mean", "Средний размер"},
                {"median", "Медиана"}, {"min", "Минимум"}, {"max", "Максимум"},
                {"p95", "P95 nearest-rank"}}) {
            lines.add(metricRow(item[1] + ", UTF-16 units",
                    CompareEngine.getMap(s1Sizes, "utf16"),
                    CompareEngine.getMap(s2Sizes, "utf16"), item[0], false, false));
        }
        lines.add("");
        lines.add("### Гистограмма (code points)");
        lines.add("");
        Map<String, Object> s1Histogram = CompareEngine.getMap(s1, "histogram");
        Map<String, Object> s2Histogram = CompareEngine.getMap(s2, "histogram");
        Map<String, Integer> s1Buckets = bucketCounts(s1Histogram);
        Map<String, Integer> s2Buckets = bucketCounts(s2Histogram);
        lines.add("| Интервал | S1 | S2 |");
        lines.add("|---|---|---|");
        for (Map.Entry<String, Integer> bucket : s1Buckets.entrySet()) {
            lines.add("| " + bucket.getKey() + " | " + bucket.getValue() + " | "
                    + s2Buckets.getOrDefault(bucket.getKey(), 0) + " |");
        }
        lines.add("| overflow | " + s1Histogram.get("overflow") + " | "
                + s2Histogram.get("overflow") + " |");
        lines.add("");
        lines.add("### Семантика поля `chars` во входных JSONL");
        lines.add("");
        lines.add("Поле `chars` не используется для статистики; размеры всегда пересчитываются из `text`.");
        lines.add("");
        lines.add("| Трактовка | S1 | S2 |");
        lines.add("|---|---|---|");
        Map<String, Object> s1Chars = CompareEngine.getMap(s1, "chars_field_semantics");
        Map<String, Object> s2Chars = CompareEngine.getMap(s2, "chars_field_semantics");
        for (String[] item : new String[][]{
                {"utf16", "совпадает с UTF-16 units"},
                {"code_points", "совпадает с code points"},
                {"mismatch", "не совпадает ни с чем"},
                {"absent", "поле отсутствует"}}) {
            lines.add("| " + item[1] + " | " + s1Chars.getOrDefault(item[0], 0)
                    + " | " + s2Chars.getOrDefault(item[0], 0) + " |");
        }
        lines.add("");

        lines.add("## 3. Покрытие и дублирование");
        lines.add("");
        lines.add("| Метрика | S1 | S2 | Δ (S2−S1) |");
        lines.add("|---|---|---|---|");
        Map<String, Object> s1Cov = CompareEngine.getMap(s1, "coverage");
        Map<String, Object> s2Cov = CompareEngine.getMap(s2, "coverage");
        lines.add(metricRow("Документов с aligned-чанками", s1Cov, s2Cov,
                "documents_with_aligned_chunks", false, false));
        lines.add(metricRow("Документов покрыто", s1Cov, s2Cov, "documents_covered", false, false));
        lines.add(metricRow("Покрытие символов", s1Cov, s2Cov, "coverage", false, true));
        lines.add(metricRow("Перекрытие чанков", s1Cov, s2Cov, "overlap_ratio", true, false));
        lines.add("| Символов покрыто (из " + s1Cov.get("source_chars") + ") | "
                + s1Cov.get("covered_chars") + " | " + s2Cov.get("covered_chars") + " | "
                + (asLong(s2Cov.get("covered_chars")) - asLong(s1Cov.get("covered_chars"))) + " |");
        Map<String, Object> s1Dup = CompareEngine.getMap(s1, "duplication");
        Map<String, Object> s2Dup = CompareEngine.getMap(s2, "duplication");
        lines.add("| Точные группы-дубликаты | " + s1Dup.get("groups") + " | "
                + s2Dup.get("groups") + " | " + comparison.get("duplicate_groups_delta") + " |");
        lines.add("| Записей в группах-дубликатах | " + s1Dup.get("records_in_groups") + " | "
                + s2Dup.get("records_in_groups") + " | — |");
        lines.add("");
        lines.add("Покрытие и перекрытие считаются только по aligned-чанкам с точным срезом исходника; "
                + "synthetic-сводки исключены и показаны в §6.");
        lines.add("");
        Integer manifestChars = s1Cov.get("manifest_chars") instanceof Number number
                ? number.intValue() : null;
        Long diff = manifestChars == null ? null : asLong(s1Cov.get("source_chars")) - manifestChars;
        lines.add("**Почему у покрытия две базы.** `source_chars` — длина нормализованного текста на диске; "
                + "`manifest totals.chars` — счётчик ingest, который не включает строки-маркеры PDF.");
        lines.add("");
        lines.add("- `source_chars = " + s1Cov.get("source_chars") + "` включает "
                + s1Cov.get("page_markers") + " строк(и) `<!-- page: N -->` с завершающим LF: "
                + s1Cov.get("page_marker_chars") + " символов.");
        lines.add("- `manifest totals.chars = " + orDash(manifestChars) + "`; разница с "
                + "`source_chars` = " + orDash(diff) + ".");
        lines.add("- S2: покрыто " + s2Cov.get("covered_chars") + " из " + s2Cov.get("source_chars")
                + "; не покрыто " + orDash(s2Cov.get("uncovered_chars")) + " символов — "
                + orDash(s2Cov.get("uncovered_trailing_newline_chars")) + " завершающих `\\n` "
                + "(по одному на документ) и " + orDash(s2Cov.get("uncovered_other_chars"))
                + " прочих. Точное покрытие = " + s2Cov.get("covered_chars") + "/"
                + s2Cov.get("source_chars") + " = "
                + Metrics.formatCoveragePct(asDouble(s2Cov.get("coverage")))
                + "; округление до 100.0% было бы ложным.");
        lines.add("- S1: покрыто " + s1Cov.get("covered_chars") + " из " + s1Cov.get("source_chars")
                + "; не покрыто " + orDash(s1Cov.get("uncovered_chars")) + " символов ("
                + orDash(s1Cov.get("uncovered_trailing_newline_chars")) + " завершающих `\\n`, "
                + orDash(s1Cov.get("uncovered_other_chars")) + " структурных пропусков AST/BPMN), "
                + "точное покрытие " + Metrics.formatCoveragePct(asDouble(s1Cov.get("coverage"))) + ".");
        lines.add("");

        lines.add("## 4. Разрывы на границах");
        lines.add("");
        lines.add("| Тип разрыва | S1 разрывы / границы | S2 разрывы / границы | S1 доля | S2 доля | Δ |");
        lines.add("|---|---|---|---|---|---|");
        Map<String, Object> s1Boundaries = CompareEngine.getMap(s1, "boundaries");
        Map<String, Object> s2Boundaries = CompareEngine.getMap(s2, "boundaries");
        Map<String, Object> boundaryDeltas = CompareEngine.getMap(comparison, "boundary_rate_delta");
        for (String[] item : new String[][]{
                {"sentence", "Предложение"}, {"java_method", "Java-функция"},
                {"markdown_table", "Markdown-таблица"}, {"markdown_list", "Markdown-список"}}) {
            Map<String, Object> left = CompareEngine.getMap(s1Boundaries, "kinds", item[0]);
            Map<String, Object> right = CompareEngine.getMap(s2Boundaries, "kinds", item[0]);
            lines.add("| " + item[1] + " | " + left.get("breaks") + " / "
                    + left.get("eligible_boundaries") + " | " + right.get("breaks") + " / "
                    + right.get("eligible_boundaries") + " | "
                    + Metrics.formatPct(asDouble(left.get("rate"))) + " | "
                    + Metrics.formatPct(asDouble(right.get("rate"))) + " | "
                    + Metrics.formatPct(asDouble(boundaryDeltas.get(item[0]))) + " |");
        }
        lines.add("");
        lines.add("Всего событий границ: S1 " + s1Boundaries.get("boundary_events") + ", S2 "
                + s2Boundaries.get("boundary_events") + "; уникальных offset-границ: S1 "
                + s1Boundaries.get("unique_boundaries") + ", S2 "
                + s2Boundaries.get("unique_boundaries") + ". Дедуплицировано перекрытием: S1 "
                + s1Boundaries.get("deduplicated_by_offset") + ", S2 "
                + s2Boundaries.get("deduplicated_by_offset") + ".");
        lines.add("");

        lines.add("## 5. Потери контекста");
        lines.add("");
        lines.add("| Метрика | S1 | S2 | Δ (S2−S1) |");
        lines.add("|---|---|---|---|");
        Map<String, Object> s1Loss = CompareEngine.getMap(s1, "context_loss");
        Map<String, Object> s2Loss = CompareEngine.getMap(s2, "context_loss");
        lines.add("| Применимых aligned-чанков | " + s1Loss.get("eligible_chunks") + " | "
                + s2Loss.get("eligible_chunks") + " | — |");
        lines.add(metricRow("Text context-loss, чанков",
                CompareEngine.getMap(s1Loss, "text_loss"),
                CompareEngine.getMap(s2Loss, "text_loss"), "chunks", false, false));
        lines.add(metricRow("Text context-loss, доля",
                CompareEngine.getMap(s1Loss, "text_loss"),
                CompareEngine.getMap(s2Loss, "text_loss"), "ratio", true, false));
        lines.add(metricRow("Effective context-loss, чанков",
                CompareEngine.getMap(s1Loss, "effective_loss"),
                CompareEngine.getMap(s2Loss, "effective_loss"), "chunks", false, false));
        lines.add(metricRow("Effective context-loss, доля",
                CompareEngine.getMap(s1Loss, "effective_loss"),
                CompareEngine.getMap(s2Loss, "effective_loss"), "ratio", true, false));
        lines.add("| Скомпенсировано метаданными | " + s1Loss.get("compensated_chunks") + " | "
                + s2Loss.get("compensated_chunks") + " | — |");
        lines.add("");
        lines.add("Text context-loss считает дефицит только по тексту чанка; effective — с учётом "
                + "метаданных `title`/`section` для документов и `symbol`/`fqn` для Java. Это две "
                + "разные величины, а не попытка «улучшить» первую.");
        lines.add("");
        lines.add("### Семантический context-loss (эвристика)");
        lines.add("");
        for (String name : List.of("s1", "s2")) {
            Map<String, Object> semantic = CompareEngine.getMap(
                    report, "strategies", name, "semantic_context_loss");
            String label = name.toUpperCase(Locale.ROOT);
            if (!Boolean.TRUE.equals(semantic.get("available"))) {
                lines.add("- **" + label + "**: не вычислен — "
                        + semantic.getOrDefault("reason", "нет векторов") + ".");
            } else {
                Map<String, Object> cosine = CompareEngine.getMap(semantic, "cosine");
                lines.add("- **" + label + "**: порог `" + semantic.get("threshold") + "`, чанков `"
                        + semantic.get("chunks") + "`, ниже порога `" + semantic.get("below_threshold")
                        + "` (" + Metrics.formatPct(asDouble(semantic.get("below_threshold_ratio")))
                        + "); средний cosine `" + Metrics.formatNumber(cosine.get("mean"))
                        + "`, P95 `" + Metrics.formatNumber(cosine.get("p95")) + "`.");
            }
        }
        lines.add("");

        lines.add("## 6. Целостность индексов и диагностика");
        lines.add("");
        lines.add("| Проверка | S1 | S2 |");
        lines.add("|---|---|---|");
        Map<String, Object> s1Counts = CompareEngine.getMap(s1, "counts");
        Map<String, Object> s2Counts = CompareEngine.getMap(s2, "counts");
        for (String[] item : new String[][]{
                {"records", "Записей chunks"}, {"unique_ids", "Уникальных chunk_id"},
                {"synthetic", "Synthetic-сводок (исключены)"},
                {"aligned", "Aligned точных срезов"}, {"unaligned", "Не удалось выровнять"},
                {"unresolved", "Не найден путь"}, {"ambiguous", "Неоднозначный путь"}}) {
            lines.add("| " + item[1] + " | " + s1Counts.get(item[0]) + " | "
                    + s2Counts.get(item[0]) + " |");
        }
        lines.add("");
        lines.add("| Index | S1 | S2 |");
        lines.add("|---|---|---|");
        Map<String, Object> s1Index = CompareEngine.getMap(s1, "index");
        Map<String, Object> s2Index = CompareEngine.getMap(s2, "index");
        lines.add("| Каталог | `" + orDash(s1Index.get("dir")) + "` | `" + orDash(s2Index.get("dir")) + "` |");
        lines.add("| Источник векторов | " + orDash(s1Index.get("vectors_source")) + " | "
                + orDash(s2Index.get("vectors_source")) + " |");
        lines.add("| dim (meta) | " + metaField(s1Index, "dim") + " | " + metaField(s2Index, "dim") + " |");
        lines.add("| maxTokens | " + metaField(s1Index, "maxTokens") + " | "
                + metaField(s2Index, "maxTokens") + " |");
        lines.add("| Векторов | " + crossField(s1Index, "vector_ids") + " | "
                + crossField(s2Index, "vector_ids") + " |");
        lines.add("| Missing vectors | " + crossField(s1Index, "missing_vectors_count") + " | "
                + crossField(s2Index, "missing_vectors_count") + " |");
        lines.add("| Dim match | " + crossField(s1Index, "dim_match") + " | "
                + crossField(s2Index, "dim_match") + " |");
        lines.add("");

        lines.add("## 7. Ручной аудит ложных срабатываний");
        lines.add("");
        lines.add("`violations_audit.csv` содержит по строке на каждый разрыв. Контекст описан нейтрально "
                + "(тип конструкции и диапазон строк), исходный текст в CSV не попадает. Реальные "
                + "фрагменты для проверки — только в `examples/` (git-ignored). Заполненные вручную "
                + "колонки `manual_verdict`, `is_false_positive`, `notes` сохраняются при повторном "
                + "прогоне по `violation_id` (пока совпадают `chunk_id`/`kind`/offset/role); протокол и "
                + "итоговая таблица проверки — в `comparison/manual_audit.md`, машинночитаемые решения — "
                + "в `comparison/audit_decisions.json` (оба файла переживают очистку generated-артефактов).");
        lines.add("");
        lines.add("Строк на ручную разметку: S1 "
                + CompareEngine.getMapList(s1Boundaries, "violations").size() + ", S2 "
                + CompareEngine.getMapList(s2Boundaries, "violations").size() + ".");
        lines.add("");

        lines.add("## 8. Безопасные synthetic-иллюстрации");
        lines.add("");
        lines.add("Примеры ниже полностью синтетические и не взяты из приватного корпуса.");
        lines.add("");
        for (Map<String, Object> example : CompareEngine.getMapList(report, "safe_synthetic_examples")) {
            lines.add("**" + example.get("kind") + "**");
            lines.add("");
            lines.add("Чисто:");
            lines.add("```text");
            lines.add(String.valueOf(example.get("clean")));
            lines.add("```");
            lines.add("");
            lines.add("Разрыв:");
            lines.add("```text");
            lines.add(String.valueOf(example.get("break")));
            lines.add("```");
            lines.add("");
        }
        lines.add("## 9. Ограничения");
        lines.add("");
        for (Object limitation : (List<?>) report.get("limitations")) {
            lines.add("- " + limitation);
        }
        lines.add("");
        lines.add("## 10. Воспроизведение");
        lines.add("");
        lines.add("```bash");
        lines.add("mvn -q exec:java -Dexec.args=\"compare --s1 data/s1-chunks.jsonl "
                + "--s2 data/s2-chunks.jsonl --corpus " + corpusInput.get("root")
                + " --index-s1 data/index-s1 "
                + "--index-s2 data/index-s2 --out comparison/ --strict\"");
        lines.add("```");
        lines.add("");
        return String.join("\n", lines);
    }

    private static String metricRow(String label, Map<String, Object> first,
                                    Map<String, Object> second, String key,
                                    boolean percent, boolean coverage) {
        Object left = first.get(key);
        Object right = second.get(key);
        Object deltaValue = Metrics.delta(left, right);
        String leftText;
        String rightText;
        String deltaText;
        if (coverage) {
            leftText = Metrics.formatCoveragePct(asDouble(left));
            rightText = Metrics.formatCoveragePct(asDouble(right));
            deltaText = Metrics.formatCoveragePct(asDouble(deltaValue));
        } else if (percent) {
            leftText = Metrics.formatPct(asDouble(left));
            rightText = Metrics.formatPct(asDouble(right));
            deltaText = Metrics.formatPct(asDouble(deltaValue));
        } else {
            leftText = Metrics.formatNumber(left);
            rightText = Metrics.formatNumber(right);
            deltaText = Metrics.formatNumber(deltaValue);
        }
        return "| " + label + " | " + leftText + " | " + rightText + " | " + deltaText + " |";
    }

    private static Map<String, Integer> bucketCounts(Map<String, Object> histogram) {
        Map<String, Integer> counts = new LinkedHashMap<>();
        for (Map<String, Object> bucket : CompareEngine.getMapList(histogram, "buckets")) {
            counts.put(String.valueOf(bucket.get("label")),
                    bucket.get("count") instanceof Number number ? number.intValue() : 0);
        }
        return counts;
    }

    private static String metaField(Map<String, Object> index, String key) {
        Map<String, Object> meta = CompareEngine.getMap(index, "meta");
        return meta.isEmpty() ? "—" : orDash(meta.get(key));
    }

    private static String crossField(Map<String, Object> index, String key) {
        Map<String, Object> cross = CompareEngine.getMap(index, "cross_check");
        return cross.isEmpty() ? "—" : orDash(cross.get(key));
    }

    private static String shortHash(Object value) {
        return value == null ? "—" : String.valueOf(value).substring(0,
                Math.min(16, String.valueOf(value).length())) + "…";
    }

    private static String orDash(Object value) {
        return value == null ? "—" : String.valueOf(value);
    }

    private static Double asDouble(Object value) {
        return value instanceof Number number ? number.doubleValue() : null;
    }

    private static long asLong(Object value) {
        return value instanceof Number number ? number.longValue() : 0L;
    }

    // ------------------------------------------------------------------
    // Audit CSV and manual decisions
    // ------------------------------------------------------------------

    private record Decision(String manualVerdict, String isFalsePositive, String notes,
                            String chunkId, String kind, String offset, String role) {
    }

    private record AuditRow(String strategy, String kind, String chunkId, String path,
                            Object startLine, Object endLine, int boundaryOffset,
                            int boundaryLine, String role, String context) {
    }

    public static void writeAuditCsv(Path path, CompareEngine.StrategyResult s1,
                                     CompareEngine.StrategyResult s2) throws IOException {
        List<AuditRow> rows = new ArrayList<>();
        rows.addAll(auditRows("s1", s1));
        rows.addAll(auditRows("s2", s2));
        rows.sort(Comparator
                .comparing(AuditRow::strategy)
                .thenComparing(AuditRow::kind)
                .thenComparing(row -> row.path() == null ? "" : row.path())
                .thenComparingInt(AuditRow::boundaryOffset)
                .thenComparing(row -> row.chunkId() == null ? "" : row.chunkId()));

        Map<String, Decision> decisions = readDecisionsJson(
                path.getParent() == null ? path.resolveSibling("audit_decisions.json")
                        : path.getParent().resolve("audit_decisions.json"));
        decisions.putAll(readDecisionsCsv(path));

        StringBuilder content = new StringBuilder();
        content.append("violation_id,strategy,kind,chunk_id,path,start_line,end_line,")
                .append("boundary_offset,boundary_line,boundary_role,context,")
                .append("manual_verdict,is_false_positive,notes\n");
        Map<String, Integer> counters = new LinkedHashMap<>();
        for (AuditRow row : rows) {
            String counterKey = row.strategy() + "\u0000" + row.kind();
            int counter = counters.merge(counterKey, 1, Integer::sum);
            String violationId = row.strategy() + "-" + row.kind() + "-"
                    + String.format(Locale.ROOT, "%04d", counter);
            Decision restored = restoreDecision(decisions.get(violationId), row);
            List<String> fields = new ArrayList<>();
            fields.add(violationId);
            fields.add(row.strategy());
            fields.add(row.kind());
            fields.add(row.chunkId() == null ? "" : row.chunkId());
            fields.add(row.path() == null ? "" : row.path());
            fields.add(row.startLine() == null ? "" : String.valueOf(row.startLine()));
            fields.add(row.endLine() == null ? "" : String.valueOf(row.endLine()));
            fields.add(Integer.toString(row.boundaryOffset()));
            fields.add(Integer.toString(row.boundaryLine()));
            fields.add(row.role());
            fields.add(row.context());
            fields.add(restored == null ? "" : restored.manualVerdict());
            fields.add(restored == null ? "" : restored.isFalsePositive());
            fields.add(restored == null ? "" : restored.notes());
            content.append(csvLine(fields)).append('\n');
        }
        AnalysisIo.writeAtomic(path, content.toString());
    }

    private static List<AuditRow> auditRows(String strategy, CompareEngine.StrategyResult result) {
        List<AuditRow> rows = new ArrayList<>();
        for (Map<String, Object> violation : CompareEngine.getMapList(
                result.data(), "boundaries", "violations")) {
            rows.add(new AuditRow(strategy,
                    String.valueOf(violation.get("kind")),
                    String.valueOf(violation.get("chunk_id")),
                    String.valueOf(violation.get("path")),
                    violation.get("start_line"),
                    violation.get("end_line"),
                    ((Number) violation.get("boundary_offset")).intValue(),
                    ((Number) violation.get("boundary_line")).intValue(),
                    String.valueOf(violation.get("boundary_role")),
                    String.valueOf(violation.get("context"))));
        }
        return rows;
    }

    private static Decision restoreDecision(Decision saved, AuditRow row) {
        if (saved == null) {
            return null;
        }
        if (!String.valueOf(row.chunkId()).equals(saved.chunkId())
                || !row.kind().equals(saved.kind())
                || !String.valueOf(row.boundaryOffset()).equals(saved.offset())
                || !row.role().equals(saved.role())) {
            return null;
        }
        return saved;
    }

    private static Decision normalizeDecision(Map<String, String> row) {
        String verdict = row.getOrDefault("manual_verdict", "");
        String falsePositive = row.getOrDefault("is_false_positive", "");
        String notes = row.getOrDefault("notes", "");
        if (verdict.isBlank() && falsePositive.isBlank() && notes.isBlank()) {
            return null;
        }
        return new Decision(verdict, falsePositive, notes,
                row.getOrDefault("chunk_id", ""),
                row.getOrDefault("kind", ""),
                row.getOrDefault("boundary_offset", ""),
                row.getOrDefault("boundary_role", ""));
    }

    static Map<String, Decision> readDecisionsJson(Path path) {
        Map<String, Decision> decisions = new LinkedHashMap<>();
        if (!Files.isRegularFile(path)) {
            return decisions;
        }
        try {
            JsonNode payload = FixedChunker.MAPPER.readTree(CodePoints.readUtf8(path));
            JsonNode raw = payload == null ? null : payload.get("decisions");
            if (raw == null || !raw.isObject()) {
                throw AnalysisException.config(
                        "audit decisions " + path + " must contain an object 'decisions'");
            }
            var fields = raw.fields();
            while (fields.hasNext()) {
                var entry = fields.next();
                if (!entry.getValue().isObject()) {
                    throw AnalysisException.config("audit decision '" + entry.getKey()
                            + "' must be an object");
                }
                Map<String, String> row = new LinkedHashMap<>();
                for (String key : List.of("manual_verdict", "is_false_positive", "notes",
                        "chunk_id", "kind", "boundary_offset", "boundary_role")) {
                    row.put(key, entry.getValue().path(key).asText(""));
                }
                Decision normalized = normalizeDecision(row);
                if (normalized != null) {
                    decisions.put(entry.getKey(), normalized);
                }
            }
        } catch (IOException e) {
            throw AnalysisException.config("cannot read audit decisions " + path + ": " + e.getMessage(), e);
        }
        return decisions;
    }

    static Map<String, Decision> readDecisionsCsv(Path path) {
        Map<String, Decision> decisions = new LinkedHashMap<>();
        if (!Files.isRegularFile(path)) {
            return decisions;
        }
        try {
            List<List<String>> rows = parseCsv(CodePoints.readUtf8(path));
            if (rows.isEmpty()) {
                return decisions;
            }
            List<String> header = rows.get(0);
            Map<String, Integer> index = new LinkedHashMap<>();
            for (int column = 0; column < header.size(); column++) {
                index.put(header.get(column).strip(), column);
            }
            for (int rowIndex = 1; rowIndex < rows.size(); rowIndex++) {
                List<String> values = rows.get(rowIndex);
                if (values.size() == 1 && values.get(0).isBlank()) {
                    continue;
                }
                Map<String, String> row = new LinkedHashMap<>();
                for (Map.Entry<String, Integer> entry : index.entrySet()) {
                    int column = entry.getValue();
                    row.put(entry.getKey(), column < values.size() ? values.get(column) : "");
                }
                String violationId = row.getOrDefault("violation_id", "").strip();
                if (violationId.isEmpty()) {
                    continue;
                }
                Decision normalized = normalizeDecision(row);
                if (normalized != null) {
                    decisions.put(violationId, normalized);
                }
            }
        } catch (IOException e) {
            throw AnalysisException.config("cannot read audit CSV " + path + ": " + e.getMessage(), e);
        }
        return decisions;
    }

    private static List<List<String>> parseCsv(String content) {
        List<List<String>> rows = new ArrayList<>();
        List<String> row = new ArrayList<>();
        StringBuilder field = new StringBuilder();
        boolean quoted = false;
        for (int index = 0; index < content.length(); index++) {
            char c = content.charAt(index);
            if (quoted) {
                if (c == '"') {
                    if (index + 1 < content.length() && content.charAt(index + 1) == '"') {
                        field.append('"');
                        index++;
                    } else {
                        quoted = false;
                    }
                } else {
                    field.append(c);
                }
            } else if (c == '"') {
                quoted = true;
            } else if (c == ',') {
                row.add(field.toString());
                field.setLength(0);
            } else if (c == '\n') {
                row.add(field.toString());
                field.setLength(0);
                rows.add(row);
                row = new ArrayList<>();
            } else if (c != '\r') {
                field.append(c);
            }
        }
        if (field.length() > 0 || !row.isEmpty()) {
            row.add(field.toString());
            rows.add(row);
        }
        return rows;
    }

    private static String csvLine(List<String> fields) {
        StringBuilder line = new StringBuilder();
        for (int index = 0; index < fields.size(); index++) {
            if (index > 0) {
                line.append(',');
            }
            line.append(csvField(fields.get(index)));
        }
        return line.toString();
    }

    private static String csvField(String value) {
        String safe = value == null ? "" : value;
        if (safe.contains(",") || safe.contains("\"") || safe.contains("\n") || safe.contains("\r")) {
            return '"' + safe.replace("\"", "\"\"") + '"';
        }
        return safe;
    }

    // ------------------------------------------------------------------
    // Local examples
    // ------------------------------------------------------------------

    public static void writeExamples(Path directory, CompareEngine.StrategyResult s1,
                                     CompareEngine.StrategyResult s2, int maxExamples) throws IOException {
        Files.createDirectories(directory);
        AnalysisIo.writeAtomic(directory.resolve("README.md"),
                "# Local manual-audit examples\n\n"
                        + "This directory contains real source excerpts from the local (git-ignored) corpus.\n"
                        + "It must never be committed. `report.md`/`report.json` contain aggregates only.\n");
        Map<String, List<Map<String, Object>>> byKind = new TreeMap<>();
        for (CompareEngine.StrategyResult strategy : List.of(s1, s2)) {
            for (Map<String, Object> violation : CompareEngine.getMapList(
                    strategy.data(), "boundaries", "violations")) {
                String key = strategy.name() + "\u0000" + violation.get("kind");
                byKind.computeIfAbsent(key, ignored -> new ArrayList<>()).add(violation);
            }
        }
        for (Map.Entry<String, List<Map<String, Object>>> entry : byKind.entrySet()) {
            String[] key = entry.getKey().split("\u0000", 2);
            String name = key[0];
            String kind = key[1];
            List<String> lines = new ArrayList<>();
            lines.add("# " + name + " / " + kind);
            lines.add("");
            lines.add("Local, git-ignored examples for manual false-positive review.");
            lines.add("");
            List<Map<String, Object>> violations = entry.getValue();
            int limit = Math.min(maxExamples, violations.size());
            for (int index = 0; index < limit; index++) {
                Map<String, Object> violation = violations.get(index);
                String text = String.valueOf(violation.get("chunk_text"));
                int cpLength = CodePoints.length(text);
                String excerpt = CodePoints.substring(text, 0, Math.min(400, cpLength))
                        + (cpLength > 400 ? "…" : "");
                lines.add("## Example " + (index + 1));
                lines.add("");
                lines.add("- chunk_id: `" + violation.get("chunk_id") + "`");
                lines.add("- path: `" + violation.get("path") + "`");
                lines.add("- lines: " + violation.get("start_line") + "–" + violation.get("end_line"));
                lines.add("- boundary: offset " + violation.get("boundary_offset") + " ("
                        + violation.get("boundary_role") + "), line " + violation.get("boundary_line"));
                lines.add("- context: " + violation.get("context"));
                lines.add("");
                lines.add("```");
                lines.add(excerpt);
                lines.add("```");
                lines.add("");
            }
            AnalysisIo.writeAtomic(directory.resolve(name + "-" + kind + ".md"),
                    String.join("\n", lines));
        }
    }
}
