package com.ilyalivingstone.aiadvent.day20.orchestration.mcp;

import com.ilyalivingstone.aiadvent.day20.orchestration.config.OrchestrationProperties;

/** Фабрика MCP-сессий: единственная точка, знающая про транспорт и SDK. */
public interface McpSessionFactory {

    McpSession open(String serverName, OrchestrationProperties.ServerProperties properties);
}
