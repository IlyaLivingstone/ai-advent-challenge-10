package com.ilyalivingstone.aiadvent.day21.corpus;

import com.ilyalivingstone.aiadvent.day21.corpus.CorpusConfig.NormalizationConfig;
import com.ilyalivingstone.aiadvent.day21.io.TextLines;

import java.text.Normalizer;
import java.util.regex.Pattern;

/**
 * Детерминированная нормализация текста корпуса.
 *
 * <p>Профиль {@code verbatim} сохраняет отступы и пустые строки (нужны
 * structure-aware chunker'у), профиль {@code prose} чистит текст PDF:
 * неразрывные пробелы, переносы слов, серии пробелов и пустые строки.</p>
 */
public final class TextNormalizer {

    private static final Pattern PAGE_MARKER = Pattern.compile("(?m)^<!-- page: \\d+ -->\\n?");
    private static final Pattern DEHYPHENATE = Pattern.compile(
            "(?<=[A-Za-zА-Яа-яЁё])-\\n(?=[a-zа-яё])");
    private static final Pattern TRAILING_NEWLINES = Pattern.compile("^\\n+|\\n+$");

    private TextNormalizer() {
    }

    public static String normalizeNewlines(String text) {
        return text.replace("\r\n", "\n").replace('\r', '\n');
    }

    public static String normalizeVerbatim(String text, NormalizationConfig config) {
        NormalizationConfig cfg = config == null ? NormalizationConfig.defaults() : config;
        String normalized = Normalizer.normalize(normalizeNewlines(text), Normalizer.Form.NFC);
        normalized = stripBom(normalized);
        if (cfg.stripTrailingWhitespace()) {
            String[] lines = normalized.split("\n", -1);
            StringBuilder sb = new StringBuilder(normalized.length());
            for (int i = 0; i < lines.length; i++) {
                if (i > 0) {
                    sb.append('\n');
                }
                sb.append(lines[i].stripTrailing());
            }
            normalized = sb.toString();
        }
        normalized = TRAILING_NEWLINES.matcher(normalized).replaceAll("");
        return normalized.isEmpty() ? "" : normalized + "\n";
    }

    public static String normalizeProse(String text, NormalizationConfig config) {
        NormalizationConfig cfg = config == null ? NormalizationConfig.defaults() : config;
        String normalized = Normalizer.normalize(normalizeNewlines(text), Normalizer.Form.NFC);
        for (String source : new String[]{"\u00a0", "\u202f", "\u2007", "\u2009", "\u200a", "\t"}) {
            normalized = normalized.replace(source, " ");
        }
        for (String invisible : new String[]{"\u00ad", "\u200b", "\u200c", "\u200d", "\ufeff"}) {
            normalized = normalized.replace(invisible, "");
        }
        normalized = DEHYPHENATE.matcher(normalized).replaceAll("");
        String[] lines = normalized.split("\n", -1);
        StringBuilder sb = new StringBuilder(normalized.length());
        for (int i = 0; i < lines.length; i++) {
            if (i > 0) {
                sb.append('\n');
            }
            sb.append(lines[i].replaceAll(" {2,}", " ").strip());
        }
        normalized = sb.toString();
        int maxBlank = Math.max(0, cfg.maxBlankLines());
        normalized = Pattern.compile("\\n{" + (maxBlank + 2) + ",}")
                .matcher(normalized).replaceAll("\n".repeat(maxBlank + 1));
        normalized = TRAILING_NEWLINES.matcher(normalized).replaceAll("");
        return normalized.isEmpty() ? "" : normalized + "\n";
    }

    /**
     * Длина текста в code points без строк-маркеров PDF
     * ({@code <!-- page: N -->}) — контракт manifest-поля {@code chars}.
     */
    public static int contentChars(String text) {
        return TextLines.codePointLength(PAGE_MARKER.matcher(text).replaceAll(""));
    }

    public static String stripBom(String text) {
        return text.startsWith("\ufeff") ? text.substring(1) : text;
    }
}
