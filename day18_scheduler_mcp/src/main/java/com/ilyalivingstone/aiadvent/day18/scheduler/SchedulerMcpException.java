package com.ilyalivingstone.aiadvent.day18.scheduler;

/** Ошибка MCP-вызова или MCP-инструмента, полученная планировщиком. */
public class SchedulerMcpException extends RuntimeException {
    public SchedulerMcpException(String message) {
        super(message);
    }

    public SchedulerMcpException(String message, Throwable cause) {
        super(message, cause);
    }
}
