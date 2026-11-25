package com.ilyalivingstone.aiadvent.day18.scheduler;

/** Конфликт состояния: повторный ручной запуск во время активного запуска. */
public class SchedulerConflictException extends RuntimeException {
    public SchedulerConflictException(String message) {
        super(message);
    }
}
