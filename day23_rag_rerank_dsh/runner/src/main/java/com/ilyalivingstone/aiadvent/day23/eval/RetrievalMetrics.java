package com.ilyalivingstone.aiadvent.day23.eval;

import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Set;

/**
 * Retrieval-метрики Day 23 (контракт, раздел 8.1).
 *
 * <p>Считаются по финальной выдаче после {@code postTopK}. {@code hit@k}
 * требует хотя бы один required-чанк в top-k, {@code coverage@k} — все
 * required-чанки. Мусор — чанк, которого нет в полном {@code chunk_ids}
 * индекса (gold, но не required, мусором не считается). MRR — вклад
 * {@code 1 / firstRequiredRank} или 0.</p>
 */
public final class RetrievalMetrics {

    /** k, для которых контракт требует hit/coverage. */
    public static final List<Integer> KS = List.of(1, 3, 5);

    private RetrievalMetrics() {
    }

    /** Метрики одного элемента {@code (questionId, variant, index)}. */
    public record ItemMetrics(
            List<String> returnedIds,
            List<Integer> requiredRanks,
            int firstRequiredRank,
            boolean hitAt1,
            boolean hitAt3,
            boolean hitAt5,
            boolean hitAtPostTopK,
            boolean coverageAt1,
            boolean coverageAt3,
            boolean coverageAt5,
            boolean coverageAtPostTopK,
            int noiseCount,
            double noiseRatio,
            double mrrContribution) {

        public ItemMetrics {
            returnedIds = List.copyOf(returnedIds);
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

    /**
     * @param returnedIds финальная выдача в порядке ранжирования (1-based ранги)
     * @param requiredIds {@code required_chunk_ids} выбранного индекса
     * @param goldIds     полный {@code chunk_ids} выбранного индекса
     * @param postTopK    размер контекста; {@code hit/coverage@postTopK} считаются по нему
     */
    public static ItemMetrics evaluate(List<String> returnedIds, List<String> requiredIds,
                                       List<String> goldIds, int postTopK) {
        if (requiredIds == null || requiredIds.isEmpty()) {
            throw new IllegalArgumentException("requiredIds не должен быть пустым");
        }
        if (postTopK < 1) {
            throw new IllegalArgumentException("postTopK должен быть >= 1, получено " + postTopK);
        }
        List<String> ranked = returnedIds == null ? List.of() : List.copyOf(returnedIds);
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

        Set<String> gold = goldIds == null ? Set.of() : new HashSet<>(goldIds);
        int noiseCount = 0;
        for (String chunkId : ranked) {
            if (!gold.contains(chunkId)) {
                noiseCount++;
            }
        }
        double noiseRatio = ranked.isEmpty()
                ? 0.0
                : noiseCount / (double) ranked.size();
        double mrr = firstRank == 0 ? 0.0 : 1.0 / firstRank;

        return new ItemMetrics(
                ranked,
                List.copyOf(ranks),
                firstRank,
                hit(ranks, 1),
                hit(ranks, 3),
                hit(ranks, 5),
                hit(ranks, postTopK),
                coverage(ranks, 1),
                coverage(ranks, 3),
                coverage(ranks, 5),
                coverage(ranks, postTopK),
                noiseCount,
                noiseRatio,
                mrr);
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
}
