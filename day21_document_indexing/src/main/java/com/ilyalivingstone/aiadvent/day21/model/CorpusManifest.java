package com.ilyalivingstone.aiadvent.day21.model;

import java.util.List;
import java.util.Map;

/**
 * Модель {@code corpus/manifest.json}: нормализованный корпус, SHA-256 артефактов,
 * page-equivalent и происхождение документов. Пути относительные, абсолютных
 * путей и временных меток нет.
 */
public record CorpusManifest(
        int schemaVersion,
        String generator,
        CorpusLayout corpus,
        PageEquivalentInfo pageEquivalent,
        Map<String, SourceInfo> sources,
        Totals totals,
        Map<String, SourceTypeSummary> bySourceType,
        List<DocumentEntry> documents) {

    /** Раскладка корпуса: единица сканирования, raw-кэш и маркер git. */
    public record CorpusLayout(String unit, String raw, String gitMarker) {
    }

    /** Формула page-equivalent и целевые границы. */
    public record PageEquivalentInfo(
            int charsPerPage,
            String counting,
            double total,
            int targetMin,
            List<Integer> targetRange) {
    }

    /** Источник корпуса: git или обычный каталог; commit SHA только если он реально есть. */
    public record SourceInfo(String repo, String kind, String commitSha, boolean dirty) {
    }

    /** Итоги корпуса. */
    public record Totals(int documents, int chars, long bytes, int pages, double pagesEquivalent) {
    }

    /** Агрегат по source type. */
    public record SourceTypeSummary(int documents, int chars, double pagesEquivalent) {
    }

    /**
     * Документ манифеста.
     *
     * @param origin происхождение: file/url/generated; ключи и значения зависят от типа
     */
    public record DocumentEntry(
            String path,
            String rawPath,
            String sourceType,
            String source,
            String format,
            String normalization,
            String title,
            Map<String, Object> origin,
            long bytes,
            String sha256,
            String sha256Raw,
            Long bytesRaw,
            int chars,
            int lines,
            Integer pages,
            double pagesEquivalent) {
    }
}
