package com.ilyalivingstone.aiadvent.day18.scheduler;

/** Способ повторения фоновой задачи. */
public enum ScheduleType {
    CRON,
    FIXED_DELAY,
    FIXED_RATE;

    public static ScheduleType parse(String value) {
        if (value == null || value.isBlank()) {
            throw new SchedulerValidationException("scheduleType обязателен: CRON, FIXED_DELAY или FIXED_RATE");
        }
        try {
            return ScheduleType.valueOf(value.strip().toUpperCase(java.util.Locale.ROOT).replace('-', '_'));
        } catch (IllegalArgumentException error) {
            throw new SchedulerValidationException(
                    "Неизвестный scheduleType: " + value + ". Допустимо: CRON, FIXED_DELAY, FIXED_RATE");
        }
    }
}
