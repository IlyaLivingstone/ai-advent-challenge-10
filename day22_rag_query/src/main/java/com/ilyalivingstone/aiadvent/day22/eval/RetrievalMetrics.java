package com.ilyalivingstone.aiadvent.day22.eval;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;

/**
 * Retrieval-метрики Day 22 по контракту {@code docs/EVALUATION.md}.
 *
 * <p>Считаются только {@code required_chunk_ids}: {@code hit@k} — найден хотя
 * бы один required-чанк, {@code coverage@k} — найдены все. MRR — среднее
 * {@code 1 / rank} первого required-чанка; отсутствие даёт 0. Метрики
 * детерминированы и не зависят от ответа модели.</p>
 */
public final class RetrievalMetrics {

    public static final List<Integer> KS = List.of(1, 3, 5);

    private RetrievalMetrics() {
    }

    /**
     * Retrieval одного вопроса.
     *
     * @param topIds        chunk ids в порядке ранжирования (1-based позиции)
     * @param requiredIds   required_chunk_ids из gold
     * @param requiredRanks ранг каждого required-чанка; {@code 0} — не найден
     */
    public record QuestionResult(
            String questionId,
            List<String> topIds,
            List<String> requiredIds,
            List<Integer> requiredRanks,
            boolean hitAt1,
            boolean hitAt3,
            boolean hitAt5,
            boolean coverageAt1,
            boolean coverageAt3,
            boolean coverageAt5,
            int firstRequiredRank) {

        public QuestionResult {
            topIds = List.copyOf(topIds);
            requiredIds = List.copyOf(requiredIds);
            requiredRanks = List.copyOf(requiredRanks);
        }

        public boolean hitAt(int k) {
            return switch (k) {
                case 1 -> hitAt1;
                case 3 -> hitAt3;
                case 5 -> hitAt5;
                default -> throw new IllegalArgumentException("k must be 1, 3 or 5: " + k);
            };
        }

        public boolean coverageAt(int k) {
            return switch (k) {
                case 1 -> coverageAt1;
                case 3 -> coverageAt3;
                case 5 -> coverageAt5;
                default -> throw new IllegalArgumentException("k must be 1, 3 or 5: " + k);
            };
        }
    }

    /** Агрегат по всем вопросам. */
    public record Aggregate(
            int questions,
            int hitAt1,
            int hitAt3,
            int hitAt5,
            int coverageAt1,
            int coverageAt3,
            int coverageAt5,
            double mrr) {

        public String fraction(int value) {
            return value + "/" + questions;
        }

        public String hitAt1Text() {
            return fraction(hitAt1);
        }

        public String hitAt3Text() {
            return fraction(hitAt3);
        }

        public String hitAt5Text() {
            return fraction(hitAt5);
        }

        public String coverageAt1Text() {
            return fraction(coverageAt1);
        }

        public String coverageAt3Text() {
            return fraction(coverageAt3);
        }

        public String coverageAt5Text() {
            return fraction(coverageAt5);
        }

        public String mrrText() {
            return String.format(Locale.ROOT, "%.3f", mrr);
        }
    }

    /**
     * Оценивает один вопрос.
     *
     * @param topIds      ранжированные chunk ids (top-k retrieval)
     * @param requiredIds required_chunk_ids
     */
    public static QuestionResult evaluate(String questionId, List<String> topIds, List<String> requiredIds) {
        if (questionId == null || questionId.isBlank()) {
            throw new IllegalArgumentException("questionId must not be blank");
        }
        if (requiredIds == null || requiredIds.isEmpty()) {
            throw new IllegalArgumentException(questionId + ": requiredIds must not be empty");
        }
        List<String> ranked = topIds == null ? List.of() : List.copyOf(topIds);
        List<Integer> ranks = new ArrayList<>(requiredIds.size());
        for (String required : requiredIds) {
            int index = ranked.indexOf(required);
            ranks.add(index < 0 ? 0 : index + 1);
        }
        int firstRank = 0;
        for (int rank : ranks) {
            if (rank > 0 && (firstRank == 0 || rank < firstRank)) {
                firstRank = rank;
            }
        }
        return new QuestionResult(
                questionId,
                ranked,
                List.copyOf(requiredIds),
                List.copyOf(ranks),
                hit(ranks, 1),
                hit(ranks, 3),
                hit(ranks, 5),
                coverage(ranks, 1),
                coverage(ranks, 3),
                coverage(ranks, 5),
                firstRank);
    }

    private static boolean hit(List<Integer> ranks, int k) {
        for (int rank : ranks) {
            if (rank >= 1 && rank <= k) {
                return true;
            }
        }
        return false;
    }

    private static boolean coverage(List<Integer> ranks, int k) {
        for (int rank : ranks) {
            if (rank < 1 || rank > k) {
                return false;
            }
        }
        return true;
    }

    public static Aggregate aggregate(List<QuestionResult> results) {
        if (results == null || results.isEmpty()) {
            throw new IllegalArgumentException("results must not be empty");
        }
        int hit1 = 0;
        int hit3 = 0;
        int hit5 = 0;
        int cov1 = 0;
        int cov3 = 0;
        int cov5 = 0;
        double reciprocalRankSum = 0.0;
        for (QuestionResult result : results) {
            if (result.hitAt1()) {
                hit1++;
            }
            if (result.hitAt3()) {
                hit3++;
            }
            if (result.hitAt5()) {
                hit5++;
            }
            if (result.coverageAt1()) {
                cov1++;
            }
            if (result.coverageAt3()) {
                cov3++;
            }
            if (result.coverageAt5()) {
                cov5++;
            }
            if (result.firstRequiredRank() > 0) {
                reciprocalRankSum += 1.0 / result.firstRequiredRank();
            }
        }
        return new Aggregate(results.size(), hit1, hit3, hit5, cov1, cov3, cov5,
                reciprocalRankSum / results.size());
    }

    /** Результаты в порядке вопросов набора (для детерминированных отчётов). */
    public static Map<String, QuestionResult> byQuestion(List<QuestionResult> results) {
        Map<String, QuestionResult> map = new LinkedHashMap<>();
        for (QuestionResult result : results) {
            map.put(result.questionId(), result);
        }
        return map;
    }
}
