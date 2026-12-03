package com.ilyalivingstone.aiadvent.day23.retrieval;

import java.math.BigDecimal;
import java.math.RoundingMode;

/** Округление оценок: все внешние score/ratio — 6 знаков после запятой. */
public final class Scores {

    public static final int SCALE = 6;

    private Scores() {
    }

    public static double round6(double value) {
        if (!Double.isFinite(value)) {
            return value;
        }
        return BigDecimal.valueOf(value).setScale(SCALE, RoundingMode.HALF_UP).doubleValue();
    }

    /**
     * Lucene cosine score (после L2-нормализации) → косинус в [-1,1]:
     * {@code 2 * score - 1}, округление до 6 знаков.
     */
    public static double similarityFromLuceneScore(double score) {
        return round6(2.0 * score - 1.0);
    }
}
