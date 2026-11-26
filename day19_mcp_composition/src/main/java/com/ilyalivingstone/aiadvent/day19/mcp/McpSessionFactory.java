package com.ilyalivingstone.aiadvent.day19.mcp;

/** Фабрика MCP-сессий: единственная точка, знающая про транспорт и SDK. */
public interface McpSessionFactory {
    McpSession open(McpServerProperties properties);
}
