package com.ilyalivingstone.aiadvent.day18.mcp;

/** MCP-сервер отключён, не готов или превысил таймаут подключения. */
public class McpUnavailableException extends RuntimeException {
    public McpUnavailableException(String message) {
        super(message);
    }

    public McpUnavailableException(String message, Throwable cause) {
        super(message, cause);
    }
}
