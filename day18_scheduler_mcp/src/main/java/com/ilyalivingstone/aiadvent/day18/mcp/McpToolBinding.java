package com.ilyalivingstone.aiadvent.day18.mcp;

import com.ilyalivingstone.aiadvent.day18.ToolDefinition;
import java.util.Map;

/**
 * Зарегистрированный MCP-инструмент: имя для модели, исходное имя на сервере и
 * провалидированная JSON-схема.
 */
public record McpToolBinding(String namespacedName, String serverName, String remoteName,
                             ToolDefinition definition, Map<String, Object> inputSchema) {
}
