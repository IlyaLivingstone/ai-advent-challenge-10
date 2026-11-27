package com.ilyalivingstone.aiadvent.day20.orchestration.mcp;

/** Состояния независимого MCP-соединения. */
public enum McpConnectionState {
    DISABLED,
    IDLE,
    CONNECTING,
    READY,
    FAILED,
    CLOSED
}
