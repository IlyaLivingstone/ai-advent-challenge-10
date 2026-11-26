package com.ilyalivingstone.aiadvent.day19.mcp;

import java.util.Map;

/** Точка вызова MCP-инструмента из ToolRegistry. */
public interface McpToolInvoker {
    Map<String, Object> call(String namespacedName, Map<String, Object> arguments);
}
