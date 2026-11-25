package com.ilyalivingstone.aiadvent.day18.scheduler;

/** Ошибка HTTP-вызова mock API данных планировщика. */
public class SchedulerDataException extends RuntimeException {

    private final int status;
    private final String code;

    public SchedulerDataException(int status, String code, String message) {
        super(message);
        this.status = status;
        this.code = code;
    }

    public int status() {
        return status;
    }

    public String code() {
        return code;
    }
}
