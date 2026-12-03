package com.ilyalivingstone.aiadvent.day23.retrieval;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;

/**
 * Вариантный этап Day 23 между первым этапом и {@code postTopK}
 * (контракт, разделы 4.3, 6).
 *
 * <p>Изоляция эффектов:</p>
 * <ul>
 *   <li>{@code vector}/{@code vector-rewrite} — только kNN и усечение
 *       postTopK; preTopK на них не влияет;</li>
 *   <li>{@code vector-filter-rerank} — kNN, затем ровно preTopK кандидатов
 *       проходят threshold и heuristic rerank;</li>
 *   <li>{@code hybrid-bm25} — RRF уже выполнен первым этапом; threshold и
 *       rerank не применяются.</li>
 * </ul>
 */
public final class VariantEngine {

    private final IndexRetriever retriever;
    private final RetrievalParams params;
    private final HeuristicReranker reranker;

    public VariantEngine(IndexRetriever retriever, RetrievalParams params) {
        this.retriever = retriever;
        this.params = params;
        this.reranker = new HeuristicReranker(retriever.codeAnalyzer());
    }

    public RetrievalParams params() {
        return params;
    }

    /**
     * Выполняет вариант по эффективному запросу.
     *
     * @param variant        вариант матрицы
     * @param effectiveQuery исходный запрос (V1–V3) или переформулированный (V4)
     */
    public VariantRun run(Variant variant, String effectiveQuery) throws RetrievalException {
        retriever.requireCosineSemantics();
        return switch (variant) {
            case VECTOR, VECTOR_REWRITE -> vectorOnly(effectiveQuery);
            case VECTOR_FILTER_RERANK -> filterAndRerank(effectiveQuery);
            case HYBRID_BM25 -> hybrid(effectiveQuery);
        };
    }

    private VariantRun vectorOnly(String query) throws RetrievalException {
        List<Candidate> candidates = retriever.knnCandidates(query, params.candidatePool());
        return new VariantRun(hits(candidates, params.postTopK(), null), 0);
    }

    private VariantRun hybrid(String query) throws RetrievalException {
        List<Candidate> candidates = retriever.hybridCandidates(query, params.candidatePool());
        return new VariantRun(hits(candidates, params.postTopK(), null), 0);
    }

    private VariantRun filterAndRerank(String query) throws RetrievalException {
        List<Candidate> candidates = retriever.knnCandidates(query, params.candidatePool());
        List<RankedCandidate> stage = new ArrayList<>(Math.min(params.preTopK(), candidates.size()));
        Double threshold = params.similarityThreshold();
        int filteredOut = 0;

        for (int i = 0; i < candidates.size() && i < params.preTopK(); i++) {
            Candidate candidate = candidates.get(i);
            Double similarity = candidate.vectorSimilarity();
            if (threshold != null && (similarity == null || similarity < threshold)) {
                filteredOut++;
                continue;
            }
            String[] fields = retriever.rerankFields(candidate.docId());
            double rerankScore = reranker.score(query, fields[0], fields[1], fields[2],
                    similarity == null ? 0.0 : similarity);
            candidate.rerankScore(rerankScore);
            stage.add(new RankedCandidate(candidate, rerankScore));
        }

        stage.sort(Comparator
                .comparingDouble(RankedCandidate::rerankScore).reversed()
                .thenComparing((RankedCandidate ranked) -> ranked.candidate().vectorSimilarity(),
                        Comparator.nullsLast(Comparator.reverseOrder()))
                .thenComparing(ranked -> ranked.candidate().chunkId()));

        List<RetrievalHit> hits = new ArrayList<>(Math.min(params.postTopK(), stage.size()));
        for (int i = 0; i < stage.size() && i < params.postTopK(); i++) {
            Candidate candidate = stage.get(i).candidate();
            hits.add(retriever.toHit(candidate, threshold, candidate.rerankScore()));
        }
        return new VariantRun(hits, filteredOut);
    }

    private List<RetrievalHit> hits(List<Candidate> candidates, int limit, Double rerankScore)
            throws RetrievalException {
        List<RetrievalHit> hits = new ArrayList<>(Math.min(limit, candidates.size()));
        for (int i = 0; i < candidates.size() && i < limit; i++) {
            hits.add(retriever.toHit(candidates.get(i), params.similarityThreshold(), rerankScore));
        }
        return hits;
    }

    private record RankedCandidate(Candidate candidate, double rerankScore) {
    }
}
