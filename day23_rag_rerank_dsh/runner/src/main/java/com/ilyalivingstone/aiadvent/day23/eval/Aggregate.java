package com.ilyalivingstone.aiadvent.day23.eval;

import com.ilyalivingstone.aiadvent.day23.retrieval.Scores;
import com.ilyalivingstone.aiadvent.day23.retrieval.Variant;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Агрегат {@code (variant, index)} (контракт, раздел 8.2).
 *
 * <p>{@code mrr_sum} и счётчики хранятся отдельно от средних, чтобы Host мог
 * точно сливать агрегаты из нескольких batch-чанков: суммы складываются,
 * средние пересчитываются от {@code evaluated}. {@code returned_total} и
 * {@code filtered_out_total} добавлены для точного merge средних (контрактные
 * {@code *_mean} — производные от них).</p>
 */
public record Aggregate(
        String variant,
        String index,
        String strategy,
        int planned,
        int evaluated,
        int errors,
        int hitAt1,
        int hitAt3,
        int hitAt5,
        int hitAtPostTopK,
        int coverageAt1,
        int coverageAt3,
        int coverageAt5,
        int coverageAtPostTopK,
        double mrrSum,
        double mrr,
        int noiseCountTotal,
        double noiseRatioMean,
        long returnedTotal,
        double returnedMean,
        long filteredOutTotal,
        double filteredOutMean,
        long durationMsTotal) {

    public Aggregate {
        if (planned < 0 || evaluated < 0 || errors < 0) {
            throw new IllegalArgumentException("счётчики агрегата не могут быть отрицательными");
        }
        if (evaluated + errors != planned) {
            throw new IllegalArgumentException("aggregate: evaluated + errors != planned ("
                    + evaluated + " + " + errors + " != " + planned + ")");
        }
    }

    /** Текстовый вариант id для отчётов. */
    public String variantId() {
        return variant;
    }

    /** Победитель сравнения по одному варианту (для отчётов). */
    public static final class Accumulator {

        private final Variant variant;
        private final String index;
        private final String strategy;
        private final int planned;
        private int evaluated;
        private int errors;
        private int hit1;
        private int hit3;
        private int hit5;
        private int hitPost;
        private int cov1;
        private int cov3;
        private int cov5;
        private int covPost;
        private double mrrSum;
        private int noiseTotal;
        private double noiseRatioSum;
        private long returnedTotal;
        private long filteredTotal;
        private long durationTotal;

        Accumulator(Variant variant, String index, String strategy, int planned) {
            this.variant = variant;
            this.index = index;
            this.strategy = strategy;
            this.planned = planned;
        }

        void add(ItemResult item) {
            durationTotal += item.durationMs();
            if (!item.ok()) {
                errors++;
                return;
            }
            RetrievalMetrics.ItemMetrics metrics = item.metrics();
            evaluated++;
            if (metrics.hitAt1()) {
                hit1++;
            }
            if (metrics.hitAt3()) {
                hit3++;
            }
            if (metrics.hitAt5()) {
                hit5++;
            }
            if (metrics.hitAtPostTopK()) {
                hitPost++;
            }
            if (metrics.coverageAt1()) {
                cov1++;
            }
            if (metrics.coverageAt3()) {
                cov3++;
            }
            if (metrics.coverageAt5()) {
                cov5++;
            }
            if (metrics.coverageAtPostTopK()) {
                covPost++;
            }
            mrrSum += metrics.mrrContribution();
            noiseTotal += metrics.noiseCount();
            noiseRatioSum += metrics.noiseRatio();
            returnedTotal += item.returned().size();
            filteredTotal += item.filteredOut();
        }

        Aggregate finish() {
            double mrr = evaluated == 0 ? 0.0 : Scores.round6(mrrSum / evaluated);
            double noiseMean = evaluated == 0 ? 0.0 : Scores.round6(noiseRatioSum / evaluated);
            double returnedMean = evaluated == 0 ? 0.0 : Scores.round6(returnedTotal / (double) evaluated);
            double filteredMean = evaluated == 0 ? 0.0 : Scores.round6(filteredTotal / (double) evaluated);
            return new Aggregate(
                    variant.id(),
                    index,
                    strategy == null ? "" : strategy,
                    planned,
                    evaluated,
                    errors,
                    hit1, hit3, hit5, hitPost,
                    cov1, cov3, cov5, covPost,
                    mrrSum,
                    mrr,
                    noiseTotal,
                    noiseMean,
                    returnedTotal,
                    returnedMean,
                    filteredTotal,
                    filteredMean,
                    durationTotal);
        }
    }

    /** Строит агрегат по всем элементам пары {@code (variant, index)}. */
    public static Aggregate of(Variant variant, String index, String strategy,
                               int planned, List<ItemResult> items) {
        Accumulator accumulator = new Accumulator(variant, index, strategy, planned);
        for (ItemResult item : items) {
            if (item.variant() == variant && item.index().equals(index)) {
                accumulator.add(item);
            }
        }
        return accumulator.finish();
    }

    /**
     * Точный merge агрегатов одного {@code (variant, index)} из нескольких
     * batch-чанков: счётчики и суммы складываются, средние пересчитываются.
     */
    public static Aggregate merge(List<Aggregate> parts) {
        if (parts == null || parts.isEmpty()) {
            throw new IllegalArgumentException("parts не должен быть пустым");
        }
        Aggregate first = parts.get(0);
        int planned = 0;
        int evaluated = 0;
        int errors = 0;
        int hit1 = 0, hit3 = 0, hit5 = 0, hitPost = 0;
        int cov1 = 0, cov3 = 0, cov5 = 0, covPost = 0;
        double mrrSum = 0;
        double noiseRatioSum = 0;
        int noiseTotal = 0;
        long returnedTotal = 0;
        long filteredTotal = 0;
        long durationTotal = 0;
        for (Aggregate part : parts) {
            if (!part.variant().equals(first.variant()) || !part.index().equals(first.index())) {
                throw new IllegalArgumentException("нельзя сливать разные (variant, index): "
                        + first.variant() + "/" + first.index() + " и "
                        + part.variant() + "/" + part.index());
            }
            if (!part.strategy().equals(first.strategy())) {
                throw new IllegalArgumentException("нельзя сливать разные strategy: "
                        + first.strategy() + " и " + part.strategy());
            }
            planned += part.planned();
            evaluated += part.evaluated();
            errors += part.errors();
            hit1 += part.hitAt1();
            hit3 += part.hitAt3();
            hit5 += part.hitAt5();
            hitPost += part.hitAtPostTopK();
            cov1 += part.coverageAt1();
            cov3 += part.coverageAt3();
            cov5 += part.coverageAt5();
            covPost += part.coverageAtPostTopK();
            mrrSum += part.mrrSum();
            noiseRatioSum += part.noiseRatioMean() * part.evaluated();
            noiseTotal += part.noiseCountTotal();
            returnedTotal += part.returnedTotal();
            filteredTotal += part.filteredOutTotal();
            durationTotal += part.durationMsTotal();
        }
        return new Aggregate(
                first.variant(), first.index(), first.strategy(),
                planned, evaluated, errors,
                hit1, hit3, hit5, hitPost,
                cov1, cov3, cov5, covPost,
                mrrSum,
                evaluated == 0 ? 0.0 : Scores.round6(mrrSum / evaluated),
                noiseTotal,
                evaluated == 0 ? 0.0 : Scores.round6(noiseRatioSum / evaluated),
                returnedTotal,
                evaluated == 0 ? 0.0 : Scores.round6(returnedTotal / (double) evaluated),
                filteredTotal,
                evaluated == 0 ? 0.0 : Scores.round6(filteredTotal / (double) evaluated),
                durationTotal);
    }

    /** Группирует агрегаты по {@code (variant, index)} с сохранением порядка. */
    public static Map<String, List<Aggregate>> group(List<Aggregate> aggregates) {
        Map<String, List<Aggregate>> grouped = new LinkedHashMap<>();
        for (Aggregate aggregate : aggregates) {
            grouped.computeIfAbsent(aggregate.variant() + "|" + aggregate.index(),
                    key -> new ArrayList<>()).add(aggregate);
        }
        return grouped;
    }
}
