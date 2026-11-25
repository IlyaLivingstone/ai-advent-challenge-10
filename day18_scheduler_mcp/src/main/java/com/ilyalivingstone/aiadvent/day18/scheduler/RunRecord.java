package com.ilyalivingstone.aiadvent.day18.scheduler;

import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.UUID;

/**
 * Сохранённый результат одного запуска.
 *
 * <p>Каждый запуск (успешный или ошибочный) пишется отдельным JSON-файлом через
 * MCP-инструмент {@code save_run_result}. В записи есть runId, taskId,
 * timestamp, toolTrace и result — ровно то, что затем читает отчёт по периоду.</p>
 */
public record RunRecord(
        String runId,
        String taskId,
        String taskName,
        Instant timestamp,
        Instant startedAt,
        Instant finishedAt,
        RunStatus status,
        String prompt,
        String result,
        String error,
        List<ToolTraceEntry> toolTrace,
        int rounds,
        long durationMs,
        String model,
        String source
) {
    public RunRecord {
        runId = runId == null || runId.isBlank() ? UUID.randomUUID().toString() : runId;
        taskId = taskId == null ? "" : taskId;
        taskName = taskName == null ? "" : taskName;
        startedAt = startedAt == null ? (timestamp == null ? Instant.now() : timestamp) : startedAt;
        timestamp = timestamp == null ? startedAt : timestamp;
        finishedAt = finishedAt == null ? startedAt : finishedAt;
        status = status == null ? RunStatus.SUCCESS : status;
        prompt = prompt == null ? "" : prompt;
        result = result == null ? "" : result;
        error = error == null ? "" : error;
        toolTrace = toolTrace == null ? List.of() : List.copyOf(toolTrace);
        durationMs = durationMs > 0
                ? durationMs
                : Math.max(0, Duration.between(startedAt, finishedAt).toMillis());
        model = model == null ? "" : model;
        source = source == null || source.isBlank() ? "scheduled" : source;
    }

    public boolean successful() {
        return status == RunStatus.SUCCESS;
    }
}
