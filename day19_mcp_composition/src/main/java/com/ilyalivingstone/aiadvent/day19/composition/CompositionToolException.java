package com.ilyalivingstone.aiadvent.day19.composition;

/** Ошибка выполнения MCP-инструмента: возвращается как CallToolResult.isError=true. */
public class CompositionToolException extends RuntimeException {
    public CompositionToolException(String message) {
        super(message);
    }

    public CompositionToolException(String message, Throwable cause) {
        super(message, cause);
    }
}
