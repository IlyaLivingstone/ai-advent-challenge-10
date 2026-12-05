package com.ilyalivingstone.aiadvent.day25.service;

import com.ilyalivingstone.aiadvent.day25.retrieval.RetrievalHit;
import com.ilyalivingstone.aiadvent.day25.retrieval.Scores;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * Детерминированные gold-метрики retrieval для raw и restored (контракт §9.1).
 *
 * <p>Вход — только chunk ids (required/gold) и уже полученная выдача. Expected
 * answers, reference_standalone и прочие поля сценария сюда не попадают.
 * Метрики считаются по required:
 * <ul>
 *   <li>{@code requiredRanks} — 1-based ранг каждого required в выдаче или 0;</li>
 *   <li>{@code firstRequiredRank} — лучший ранг required или 0 (null, если required пуст);</li>
 *   <li>{@code hitAtTopK} — есть required с рангом ≤ topK;</li>
 *   <li>{@code coverageAtTopK} — все required в topK;</li>
 *   <li>{@code mrr} — {@code 1/firstRequiredRank} или 0.</li>
 * </ul>
 * {@code noiseCount} — выданные chunk_id вне gold; {@code noiseRatio} —
 * {@code noise/|hits|}. Дубликаты ids в запросе дедуплицируются с сохранением
 * первого порядка; дубликаты в выдаче — тоже (первый ранг).</p>
 */
public final class CompareMetrics {

    private CompareMetrics() {
    }

    public static CompareSide evaluate(List<RetrievalHit> hits, int topK,
                                       List<String> requiredChunkIds,
                                       List<String> goldChunkIds) {
        if (topK < 1) {
            throw new IllegalArgumentException("topK должен быть >= 1: " + topK);
        }
        List<RetrievalHit> uniqueHits = distinctHits(hits);
        List<String> required = distinctIds(requiredChunkIds);
        Set<String> gold = new LinkedHashSet<>();
        if (goldChunkIds != null) {
            gold.addAll(goldChunkIds);
        }
        gold.addAll(required);

        Map<String, Integer> rankById = new LinkedHashMap<>();
        for (int i = 0; i < uniqueHits.size(); i++) {
            rankById.putIfAbsent(uniqueHits.get(i).chunkId(), i + 1);
        }

        List<Integer> requiredRanks = new ArrayList<>(required.size());
        for (String chunkId : required) {
            requiredRanks.add(rankById.getOrDefault(chunkId, 0));
        }

        Integer firstRequiredRank = null;
        Boolean hitAtTopK = null;
        Boolean coverageAtTopK = null;
        Double mrr = null;
        if (!required.isEmpty()) {
            int first = 0;
            for (Integer rank : requiredRanks) {
                if (rank > 0 && (first == 0 || rank < first)) {
                    first = rank;
                }
            }
            firstRequiredRank = first;
            hitAtTopK = first > 0 && first <= topK;
            boolean allInTopK = true;
            for (Integer rank : requiredRanks) {
                if (rank <= 0 || rank > topK) {
                    allInTopK = false;
                    break;
                }
            }
            coverageAtTopK = allInTopK;
            mrr = first > 0 ? Scores.round6(1.0 / first) : 0.0;
        }

        int noise = 0;
        for (RetrievalHit hit : uniqueHits) {
            if (!gold.contains(hit.chunkId())) {
                noise++;
            }
        }
        double noiseRatio = uniqueHits.isEmpty()
                ? 0.0
                : Scores.round6(noise / (double) uniqueHits.size());

        return new CompareSide(uniqueHits, List.copyOf(requiredRanks), firstRequiredRank,
                hitAtTopK, coverageAtTopK, mrr, noise, noiseRatio);
    }

    private static List<RetrievalHit> distinctHits(List<RetrievalHit> hits) {
        if (hits == null || hits.isEmpty()) {
            return List.of();
        }
        Map<String, RetrievalHit> byId = new LinkedHashMap<>();
        for (RetrievalHit hit : hits) {
            byId.putIfAbsent(hit.chunkId(), hit);
        }
        return List.copyOf(byId.values());
    }

    private static List<String> distinctIds(List<String> ids) {
        if (ids == null || ids.isEmpty()) {
            return List.of();
        }
        Set<String> distinct = new LinkedHashSet<>();
        for (String id : ids) {
            if (id != null && !id.isBlank()) {
                distinct.add(id);
            }
        }
        return List.copyOf(distinct);
    }
}
