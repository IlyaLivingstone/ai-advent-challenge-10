package com.ilyalivingstone.aiadvent.day18.scheduler;

/** Ошибка валидации пользовательского ввода. */
public class SchedulerValidationException extends RuntimeException {
    public SchedulerValidationException(String message) {
        super(message);
    }
}
