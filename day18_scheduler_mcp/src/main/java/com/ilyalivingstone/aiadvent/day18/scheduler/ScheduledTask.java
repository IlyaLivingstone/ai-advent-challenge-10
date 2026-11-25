package com.ilyalivingstone.aiadvent.day18.scheduler;

import java.time.Instant;
import java.util.UUID;

/**
 * Постоянная фоновая задача Day 18.
 *
 * <p>Пользователь задаёт prompt на человеческом языке и расписание. Код
 * планировщика по расписанию отправляет prompt модели; модель сама выбирает
 * MCP-инструменты. Запись хранится в {@code tasks.json} и переживает рестарт
 * приложения вместе с {@code nextRunAt}/{@code lastRunAt}.</p>
 */
public record ScheduledTask(
        String id,
        String name,
        String prompt,
        ScheduleType scheduleType,
        String cron,
        Long fixedDelaySeconds,
        Long fixedRateSeconds,
        String timeZone,
        boolean enabled,
        TaskStatus status,
        String lastError,
        Instant nextRunAt,
        Instant lastRunAt,
        Instant lastReportAt,
        String lastRunId,
        String lastReportId,
        int runCount,
        int errorCount,
        int overlapSkips,
        boolean reportEnabled,
        String reportCron,
        String reportTimeZone,
        Instant createdAt,
        Instant updatedAt
) {
    public static final String DEFAULT_TIME_ZONE = "Europe/Moscow";

    public ScheduledTask {
        id = id == null || id.isBlank() ? UUID.randomUUID().toString() : id;
        name = name == null ? "" : name.strip();
        prompt = prompt == null ? "" : prompt.strip();
        scheduleType = scheduleType == null ? ScheduleType.FIXED_DELAY : scheduleType;
        cron = cron == null ? "" : cron.strip();
        timeZone = timeZone == null || timeZone.isBlank() ? DEFAULT_TIME_ZONE : timeZone.strip();
        status = status == null ? TaskStatus.IDLE : status;
        lastError = lastError == null ? "" : lastError;
        reportCron = reportCron == null ? "" : reportCron.strip();
        reportTimeZone = reportTimeZone == null || reportTimeZone.isBlank() ? timeZone : reportTimeZone.strip();
        lastRunId = lastRunId == null ? "" : lastRunId;
        lastReportId = lastReportId == null ? "" : lastReportId;
        createdAt = createdAt == null ? Instant.now() : createdAt;
        updatedAt = updatedAt == null ? createdAt : updatedAt;
        if (name.isBlank()) {
            name = prompt.isBlank() ? "Фоновая задача" : prompt.substring(0, Math.min(60, prompt.length()));
        }
    }

    public ScheduledTask withEnabled(boolean value, Instant now) {
        return new ScheduledTask(id, name, prompt, scheduleType, cron, fixedDelaySeconds, fixedRateSeconds,
                timeZone, value, status, lastError, nextRunAt, lastRunAt, lastReportAt, lastRunId,
                lastReportId, runCount, errorCount, overlapSkips, reportEnabled, reportCron,
                reportTimeZone, createdAt, now);
    }

    public ScheduledTask withNextRunAt(Instant value) {
        return new ScheduledTask(id, name, prompt, scheduleType, cron, fixedDelaySeconds, fixedRateSeconds,
                timeZone, enabled, status, lastError, value, lastRunAt, lastReportAt, lastRunId,
                lastReportId, runCount, errorCount, overlapSkips, reportEnabled, reportCron,
                reportTimeZone, createdAt, updatedAt);
    }

    public ScheduledTask withRunStarted(String runId, Instant startedAt) {
        return new ScheduledTask(id, name, prompt, scheduleType, cron, fixedDelaySeconds, fixedRateSeconds,
                timeZone, enabled, TaskStatus.RUNNING, lastError, nextRunAt, lastRunAt, lastReportAt,
                runId, lastReportId, runCount, errorCount, overlapSkips, reportEnabled, reportCron,
                reportTimeZone, createdAt, startedAt);
    }

    public ScheduledTask withRunFinished(RunRecord run, Instant nextRunAt) {
        boolean failed = run != null && run.status() == RunStatus.ERROR;
        return new ScheduledTask(id, name, prompt, scheduleType, cron, fixedDelaySeconds, fixedRateSeconds,
                timeZone, enabled, failed ? TaskStatus.ERROR : TaskStatus.IDLE,
                failed ? safeError(run) : "", nextRunAt,
                run == null ? lastRunAt : run.finishedAt(), lastReportAt,
                run == null ? lastRunId : run.runId(), lastReportId,
                runCount + 1, errorCount + (failed ? 1 : 0), overlapSkips, reportEnabled, reportCron,
                reportTimeZone, createdAt, Instant.now());
    }

    public ScheduledTask withError(String error, Instant nextRunAt) {
        return new ScheduledTask(id, name, prompt, scheduleType, cron, fixedDelaySeconds, fixedRateSeconds,
                timeZone, enabled, TaskStatus.ERROR, safe(error), nextRunAt, lastRunAt, lastReportAt,
                lastRunId, lastReportId, runCount, errorCount + 1, overlapSkips, reportEnabled, reportCron,
                reportTimeZone, createdAt, Instant.now());
    }

    public ScheduledTask withOverlapSkip() {
        return new ScheduledTask(id, name, prompt, scheduleType, cron, fixedDelaySeconds, fixedRateSeconds,
                timeZone, enabled, status, lastError, nextRunAt, lastRunAt, lastReportAt, lastRunId,
                lastReportId, runCount, errorCount, overlapSkips + 1, reportEnabled, reportCron,
                reportTimeZone, createdAt, Instant.now());
    }

    public ScheduledTask withReportSaved(String summaryId, Instant completedAt) {
        return new ScheduledTask(id, name, prompt, scheduleType, cron, fixedDelaySeconds, fixedRateSeconds,
                timeZone, enabled, status, lastError, nextRunAt, lastRunAt, completedAt, lastRunId,
                summaryId, runCount, errorCount, overlapSkips, reportEnabled, reportCron,
                reportTimeZone, createdAt, completedAt);
    }

    /** Обновить статус, не меняя счётчики (используется при восстановлении после рестарта). */
    public ScheduledTask withStatus(TaskStatus value, Instant now) {
        return new ScheduledTask(id, name, prompt, scheduleType, cron, fixedDelaySeconds, fixedRateSeconds,
                timeZone, enabled, value, lastError, nextRunAt, lastRunAt, lastReportAt, lastRunId,
                lastReportId, runCount, errorCount, overlapSkips, reportEnabled, reportCron,
                reportTimeZone, createdAt, now);
    }

    /** Зафиксировать ошибку расписания/отчёта без инкремента errorCount запусков. */
    public ScheduledTask withLastError(String error, Instant now) {
        return new ScheduledTask(id, name, prompt, scheduleType, cron, fixedDelaySeconds, fixedRateSeconds,
                timeZone, enabled, TaskStatus.ERROR, safe(error), nextRunAt, lastRunAt, lastReportAt,
                lastRunId, lastReportId, runCount, errorCount, overlapSkips, reportEnabled, reportCron,
                reportTimeZone, createdAt, now);
    }

    private static String safeError(RunRecord run) {
        if (run == null) {
            return "";
        }
        if (run.error() != null && !run.error().isBlank()) {
            return run.error();
        }
        return run.status() == RunStatus.ERROR ? "Запуск завершился ошибкой" : "";
    }

    private static String safe(String value) {
        return value == null ? "" : value;
    }
}
