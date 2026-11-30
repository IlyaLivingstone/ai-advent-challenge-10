package com.ilyalivingstone.aiadvent.day21.analysis;

import java.math.BigDecimal;
import java.math.RoundingMode;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.TreeSet;

/** Числовые метрики отчёта: P95 nearest-rank, гистограмма, покрытие, форматирование. */
public final class Metrics {

    private Metrics() {
    }

    /** Округление stored-метрик до 6 знаков (стабильность отчёта). */
    public static Double usize(double value) {
        return round(value, 6);
    }

    public static Double round(double value, int scale) {
        return BigDecimal.valueOf(value).setScale(scale, RoundingMode.HALF_EVEN).doubleValue();
    }

    public static Double mean(List<Double> values) {
        if (values.isEmpty()) {
            return null;
        }
        double sum = 0;
        for (double value : values) {
            sum += value;
        }
        return usize(sum / values.size());
    }

    public static Double median(List<Double> values) {
        if (values.isEmpty()) {
            return null;
        }
        List<Double> ordered = new ArrayList<>(values);
        ordered.sort(Comparator.naturalOrder());
        int size = ordered.size();
        if (size % 2 == 1) {
            return usize(ordered.get(size / 2));
        }
        return usize((ordered.get(size / 2 - 1) + ordered.get(size / 2)) / 2.0);
    }

    /** P95 по nearest-rank: sorted[ceil(percent/100 * n) - 1], ранг зажат в [1, n]. */
    public static Double percentileNearestRank(List<Double> values, double percent) {
        if (values.isEmpty()) {
            return null;
        }
        List<Double> ordered = new ArrayList<>(values);
        ordered.sort(Comparator.naturalOrder());
        int rank = (int) Math.ceil(percent / 100.0 * ordered.size());
        rank = Math.max(1, Math.min(ordered.size(), rank));
        return ordered.get(rank - 1);
    }

    public static Map<String, Object> summarizeInt(List<Integer> values) {
        Map<String, Object> summary = new LinkedHashMap<>();
        summary.put("count", values.size());
        if (values.isEmpty()) {
            summary.put("mean", null);
            summary.put("median", null);
            summary.put("min", null);
            summary.put("max", null);
            summary.put("p95", null);
            return summary;
        }
        List<Double> doubles = values.stream().map(Integer::doubleValue).toList();
        summary.put("mean", mean(doubles));
        summary.put("median", median(doubles));
        summary.put("min", values.stream().mapToInt(Integer::intValue).min().orElse(0));
        summary.put("max", values.stream().mapToInt(Integer::intValue).max().orElse(0));
        Double p95 = percentileNearestRank(doubles, 95);
        summary.put("p95", p95 == null ? null : (int) Math.round(p95));
        return summary;
    }

    public static Map<String, Object> summarizeDouble(List<Double> values) {
        Map<String, Object> summary = new LinkedHashMap<>();
        summary.put("count", values.size());
        summary.put("mean", mean(values));
        summary.put("median", median(values));
        summary.put("min", values.isEmpty() ? null : values.stream().mapToDouble(Double::doubleValue).min().orElse(0));
        summary.put("max", values.isEmpty() ? null : values.stream().mapToDouble(Double::doubleValue).max().orElse(0));
        summary.put("p95", percentileNearestRank(values, 95));
        return summary;
    }

    public static Map<String, Object> histogram(List<Integer> values, List<Integer> rawEdges) {
        Set<Integer> unique = new TreeSet<>(rawEdges);
        if (unique.isEmpty()) {
            throw AnalysisException.config("histogram edges must not be empty");
        }
        List<Integer> bounds = List.copyOf(unique);
        int[] counts = new int[bounds.size()];
        int overflow = 0;
        for (int value : values) {
            boolean placed = false;
            for (int index = 0; index < bounds.size(); index++) {
                Integer next = index + 1 < bounds.size() ? bounds.get(index + 1) : null;
                if (value >= bounds.get(index) && (next == null || value < next)) {
                    counts[index]++;
                    placed = true;
                    break;
                }
            }
            if (!placed) {
                overflow++;
            }
        }
        List<Map<String, Object>> buckets = new ArrayList<>();
        for (int index = 0; index < bounds.size(); index++) {
            Integer next = index + 1 < bounds.size() ? bounds.get(index + 1) : null;
            Map<String, Object> bucket = new LinkedHashMap<>();
            bucket.put("lo", bounds.get(index));
            bucket.put("hi", next);
            bucket.put("count", counts[index]);
            bucket.put("label", next == null
                    ? "[" + bounds.get(index) + ", +inf)"
                    : "[" + bounds.get(index) + ", " + next + ")");
            buckets.add(bucket);
        }
        Map<String, Object> result = new LinkedHashMap<>();
        result.put("unit", "code_points");
        result.put("edges", bounds);
        result.put("buckets", buckets);
        result.put("overflow", overflow);
        return result;
    }

    public static Double roundRatio(long numerator, long denominator) {
        if (denominator == 0) {
            return null;
        }
        return usize((double) numerator / (double) denominator);
    }

    public static Object delta(Object first, Object second) {
        if (!(first instanceof Number left) || !(second instanceof Number right)) {
            return null;
        }
        return usize(right.doubleValue() - left.doubleValue());
    }

    public static String formatNumber(Object value) {
        if (value == null) {
            return "—";
        }
        if (value instanceof Integer || value instanceof Long || value instanceof Short) {
            return value.toString();
        }
        if (value instanceof Double number) {
            if (Math.abs(number) >= 100) {
                return String.format(Locale.ROOT, "%.1f", number);
            }
            if (number == 0.0) {
                return "0";
            }
            String formatted = String.format(Locale.ROOT, "%.3f", number);
            while (formatted.endsWith("0")) {
                formatted = formatted.substring(0, formatted.length() - 1);
            }
            if (formatted.endsWith(".")) {
                formatted = formatted.substring(0, formatted.length() - 1);
            }
            return formatted;
        }
        return value.toString();
    }

    public static String formatPct(Double value) {
        return value == null ? "—" : String.format(Locale.ROOT, "%.1f%%", value * 100);
    }

    /**
     * Покрытие не должно округляться с 99.99% до ложных 100.0%.
     * Значения в [99.9%, 100%) печатаются с двумя знаками, ровно 100% — 100.0%.
     */
    public static String formatCoveragePct(Double value) {
        if (value == null) {
            return "—";
        }
        double pct = value * 100;
        if (pct >= 99.9 && pct < 100.0) {
            return String.format(Locale.ROOT, "%.2f%%", pct);
        }
        return String.format(Locale.ROOT, "%.1f%%", pct);
    }

    public static List<int[]> mergeIntervals(List<int[]> intervals) {
        if (intervals.isEmpty()) {
            return List.of();
        }
        List<int[]> ordered = new ArrayList<>(intervals);
        ordered.sort(Comparator.comparingInt((int[] item) -> item[0]).thenComparingInt(item -> item[1]));
        List<int[]> merged = new ArrayList<>();
        merged.add(new int[]{ordered.get(0)[0], ordered.get(0)[1]});
        for (int index = 1; index < ordered.size(); index++) {
            int[] current = ordered.get(index);
            int[] last = merged.get(merged.size() - 1);
            if (current[0] <= last[1]) {
                last[1] = Math.max(last[1], current[1]);
            } else {
                merged.add(new int[]{current[0], current[1]});
            }
        }
        return merged;
    }

    public static List<int[]> complementIntervals(List<int[]> merged, int length) {
        List<int[]> gaps = new ArrayList<>();
        int cursor = 0;
        for (int[] interval : merged) {
            if (interval[0] > cursor) {
                gaps.add(new int[]{cursor, interval[0]});
            }
            cursor = Math.max(cursor, interval[1]);
        }
        if (cursor < length) {
            gaps.add(new int[]{cursor, length});
        }
        return gaps;
    }

    public static <T> List<T> sample(List<T> items, int limit) {
        return items.size() <= limit ? List.copyOf(items) : List.copyOf(items.subList(0, limit));
    }
}
