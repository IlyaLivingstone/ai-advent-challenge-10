package com.ilyalivingstone.aiadvent.day20.orchestration.mcp;

/** Транспортная ошибка tools/call; соединение при этом переходит в FAILED. */
public class McpToolCallException extends RuntimeException {

    public McpToolCallException(String message) {
        super(message);
    }

    public McpToolCallException(String message, Throwable cause) {
        super(message, cause);
    }
}
