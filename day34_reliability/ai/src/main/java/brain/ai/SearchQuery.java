package brain.ai;

import java.text.Normalizer;
import java.util.Locale;
import java.util.regex.Pattern;

/** Keep literal terms for FTS; disambiguate short topics only for dense retrieval. */
final class SearchQuery {
    private SearchQuery() {}
    // On the control set, unrelated short queries can reach ~0.53.
    static final double MIN_SIMILARITY = 0.53;
    private static final Pattern MOS = Pattern.compile("(?iuU)\\b(?:мос|mos)(?:\\s*\\.\\s*)?(?:ру|ru)\\b");

    static String normalize(String text) {
        return MOS.matcher(Normalizer.normalize(text.strip(), Normalizer.Form.NFKC)).replaceAll("mos.ru");
    }

    static float[] embed(Embeddings model, String query) {
        var topic = switch (query.toLowerCase(Locale.ROOT)) {
            case "деньги", "финансы" -> "семейные финансы, расходы и платежи";
            case "садик" -> "детский сад";
            case "здоровье" -> "здоровье, врач и лечение";
            case "ремонт" -> "ремонт, строительство и отделка";
            case "стройка" -> "стройка, строительство и утепление дома";
            case "mos.ru" -> "mos.ru, портал мэра Москвы, электронные городские услуги";
            default -> query;
        };
        try { return model.embed(topic); }
        catch (RuntimeException unavailable) { return null; }
    }
}
