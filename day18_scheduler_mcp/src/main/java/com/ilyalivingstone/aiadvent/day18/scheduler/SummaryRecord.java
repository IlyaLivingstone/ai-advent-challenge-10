package com.ilyalivingstone.aiadvent.day18.scheduler;

import java.time.Instant;
import java.util.List;
import java.util.UUID;

/**
 * LLM-отчёт по всем запускам задачи за период.
 *
 * <p>{@code runIds} — полный перечень запусков, попавших в отчёт. Отчёт не
 * может строиться по одному последнему запуску: сервис читает все записи за
 * период через MCP {@code read_run_results} и передаёт их модели.</p>
 */
public record SummaryRecord(
        String summaryId,
        String taskId,
        String taskName,
        Instant createdAt,
        Instant from,
        Instant to,
        int runCount,
        List<String> runIds,
        String content,
        String model
) {
    public SummaryRecord {
        summaryId = summaryId == null || summaryId.isBlank() ? UUID.randomUUID().toString() : summaryId;
        taskId = taskId == null ? "" : taskId;
        taskName = taskName == null ? "" : taskName;
        createdAt = createdAt == null ? Instant.now() : createdAt;
        from = from == null ? createdAt : from;
        to = to == null ? createdAt : to;
        runIds = runIds == null ? List.of() : List.copyOf(runIds);
        runCount = runCount > 0 ? runCount : runIds.size();
        content = content == null ? "" : content;
        model = model == null ? "" : model;
    }
}
