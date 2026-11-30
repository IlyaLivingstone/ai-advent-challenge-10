package com.ilyalivingstone.aiadvent.day21.corpus;

import java.util.List;
import java.util.Map;

/**
 * Модель {@code config/corpus.json}. Валидация выполняется в
 * {@link CorpusConfigLoader}, чтобы ошибки конфигурации были явными и
 * воспроизводимыми (код возврата CLI 2).
 */
public record CorpusConfig(
        int schemaVersion,
        CorpusPaths corpus,
        Map<String, SourceConfig> sources,
        PageEquivalentConfig pageEquivalent,
        NormalizationConfig normalization,
        List<String> excludePatterns,
        List<DocumentConfig> documents,
        List<PdfConfig> pdfs,
        GeneratedReadmeConfig generatedReadme,
        List<String> requireSourceTypes) {

    /** Раскладка выходного корпуса. */
    public record CorpusPaths(String root, String unit, String raw, boolean gitMarker) {
    }

    /** Источник: git-репозиторий или обычный каталог. */
    public record SourceConfig(
            String name,
            String kind,
            String repo,
            String env,
            String defaultValue,
            String derive) {

        public boolean isGit() {
            return "git".equals(kind);
        }
    }

    /** Формула page-equivalent. */
    public record PageEquivalentConfig(
            int charsPerPage,
            String counting,
            int targetMin,
            List<Integer> targetRange,
            boolean enforceMin) {
    }

    /** Нормализация текста. */
    public record NormalizationConfig(
            String unicodeForm,
            String newline,
            boolean stripTrailingWhitespace,
            int maxBlankLines) {

        public static NormalizationConfig defaults() {
            return new NormalizationConfig("NFC", "LF", true, 1);
        }
    }

    /** Явно выбранный документ. */
    public record DocumentConfig(
            String source,
            String path,
            String dest,
            String sourceType,
            String format,
            String profile,
            String title) {
    }

    /** Публичный PDF: локальный файл или URL с pinned SHA-256. */
    public record PdfConfig(
            String dest,
            String raw,
            String sourceType,
            String format,
            String file,
            String downloadUrl,
            String title,
            String originUrl,
            String license,
            String doi,
            String retrievedAt,
            String sha256Raw,
            Long bytesRaw) {
    }

    /** Генерируемый README корпуса. */
    public record GeneratedReadmeConfig(
            boolean enabled,
            String dest,
            String sourceType,
            String title) {
    }
}
