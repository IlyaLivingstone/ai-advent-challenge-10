package com.ilyalivingstone.aiadvent.day25.service;

import com.ilyalivingstone.aiadvent.day25.retrieval.IndexInfo;

/**
 * Результат {@code POST /compare}: обе выдачи по одному индексу и topK.
 * Текст чанков не содержит — только ids, метаданные, ранги и метрики.
 */
public record CompareResult(
        IndexInfo index,
        int topK,
        CompareSide raw,
        CompareSide restored,
        long durationMs) {
}
