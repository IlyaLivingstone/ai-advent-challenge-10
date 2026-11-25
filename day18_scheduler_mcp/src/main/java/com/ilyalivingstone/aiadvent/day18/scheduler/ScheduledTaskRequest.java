package com.ilyalivingstone.aiadvent.day18.scheduler;

/**
 * Запрос API на создание/обновление фоновой задачи.
 *
 * <p>{@code scheduleType} — CRON, FIXED_DELAY или FIXED_RATE. Для CRON
 * обязателен {@code cron}; для fixed-режимов — положительная задержка/период
 * в секундах. {@code reportCron} включает отдельное расписание LLM-отчёта по
 * всем запускам задачи.</p>
 */
public record ScheduledTaskRequest(
        String name,
        String prompt,
        String scheduleType,
        String cron,
        Long fixedDelaySeconds,
        Long fixedRateSeconds,
        String timeZone,
        Boolean enabled,
        Boolean reportEnabled,
        String reportCron,
        String reportTimeZone,
        String sessionId
) {
    /** Совместимый конструктор для старых API/тестов без sessionId. */
    public ScheduledTaskRequest(String name, String prompt, String scheduleType, String cron,
                                Long fixedDelaySeconds, Long fixedRateSeconds, String timeZone,
                                Boolean enabled, Boolean reportEnabled, String reportCron,
                                String reportTimeZone) {
        this(name, prompt, scheduleType, cron, fixedDelaySeconds, fixedRateSeconds, timeZone,
                enabled, reportEnabled, reportCron, reportTimeZone, "");
    }
}
