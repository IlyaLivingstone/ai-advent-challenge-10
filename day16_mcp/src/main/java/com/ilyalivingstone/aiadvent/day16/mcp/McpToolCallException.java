package com.ilyalivingstone.aiadvent.day16.mcp;

/** Ошибка вызова MCP-инструмента: транспорт, таймаут или неизвестный инструмент. */
public class McpToolCallException extends RuntimeException {
    public McpToolCallException(String message) {
        super(message);
    }

    public McpToolCallException(String message, Throwable cause) {
        super(message, cause);
    }
}
