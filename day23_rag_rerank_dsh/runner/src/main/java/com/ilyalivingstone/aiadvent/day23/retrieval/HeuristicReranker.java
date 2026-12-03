package com.ilyalivingstone.aiadvent.day23.retrieval;

import com.ilyalivingstone.aiadvent.day23.index.Analyzers;
import org.apache.lucene.analysis.Analyzer;
import org.apache.lucene.analysis.TokenStream;
import org.apache.lucene.analysis.tokenattributes.CharTermAttribute;

import java.io.IOException;
import java.util.LinkedHashSet;
import java.util.Set;

/**
 * Детерминированный heuristic rerank варианта {@code vector-filter-rerank}
 * (контракт, раздел 6.2).
 *
 * <p>Токенизация — {@link Analyzers#code()} (тот же анализатор, что у BM25):
 * lower-case, WordDelimiterGraphFilter, без стемминга и стоп-листа; токены
 * короче 2 символов отбрасываются, дубликаты схлопываются. Модель, сеть и
 * gold не используются.</p>
 *
 * <pre>
 * rerankScore = 0.5 * termCoverage + 0.3 * max(0, vectorSimilarity) + 0.2 * titleCoverage
 * </pre>
 */
public final class HeuristicReranker {

    public static final double TERM_WEIGHT = 0.5;
    public static final double SIMILARITY_WEIGHT = 0.3;
    public static final double TITLE_WEIGHT = 0.2;

    private final Analyzer analyzer;

    public HeuristicReranker() {
        this(Analyzers.code());
    }

    public HeuristicReranker(Analyzer analyzer) {
        this.analyzer = analyzer;
    }

    /** Оценка чанка; {@code vectorSimilarity} — уже посчитанный cosine в [-1,1]. */
    public double score(String query, String text, String title, String section,
                        double vectorSimilarity) {
        Set<String> queryTokens = tokens(query);
        if (queryTokens.isEmpty()) {
            return Scores.round6(SIMILARITY_WEIGHT * Math.max(0.0, vectorSimilarity));
        }
        Set<String> textTokens = tokens(text);
        Set<String> titleTokens = tokens(join(title, section));

        double termCoverage = overlap(queryTokens, textTokens) / (double) queryTokens.size();
        double titleCoverage = overlap(queryTokens, titleTokens) / (double) queryTokens.size();
        double similarity = Math.max(0.0, vectorSimilarity);
        return Scores.round6(TERM_WEIGHT * termCoverage
                + SIMILARITY_WEIGHT * similarity
                + TITLE_WEIGHT * titleCoverage);
    }

    /** Множество токенов анализатора (lower-case, длина >= 2, без дубликатов). */
    public Set<String> tokens(String value) {
        Set<String> result = new LinkedHashSet<>();
        if (value == null || value.isBlank()) {
            return result;
        }
        try (TokenStream stream = analyzer.tokenStream("field", value)) {
            CharTermAttribute term = stream.addAttribute(CharTermAttribute.class);
            stream.reset();
            while (stream.incrementToken()) {
                String token = term.toString();
                if (token.length() >= 2) {
                    result.add(token);
                }
            }
            stream.end();
        } catch (IOException e) {
            throw new IllegalStateException("не удалось разобрать текст анализатором: " + e.getMessage(), e);
        }
        return result;
    }

    private static int overlap(Set<String> query, Set<String> field) {
        if (query.isEmpty() || field.isEmpty()) {
            return 0;
        }
        int count = 0;
        for (String token : query) {
            if (field.contains(token)) {
                count++;
            }
        }
        return count;
    }

    private static String join(String title, String section) {
        StringBuilder builder = new StringBuilder();
        if (title != null) {
            builder.append(title);
        }
        if (section != null) {
            if (builder.length() > 0) {
                builder.append(' ');
            }
            builder.append(section);
        }
        return builder.toString();
    }
}
