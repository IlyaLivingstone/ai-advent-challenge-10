package com.ilyalivingstone.aiadvent.day17.mcp;

import java.util.List;
import java.util.Map;

/**
 * Минимальная сессия MCP-клиента. Абстракция отделяет транспорт от логики
 * подключения, регистрации инструментов и обработки ошибок, поэтому весь
 * MCP-слой можно проверить без запуска внешнего процесса.
 */
public interface McpSession extends AutoCloseable {

    McpServerInfo initialize();

    List<McpToolDescriptor> listTools();

    McpCallResult callTool(String remoteName, Map<String, Object> arguments);

    @Override
    void close();

    record McpServerInfo(String name, String version, String protocolVersion,
                         String instructions, Map<String, Object> capabilities) {
    }

    record McpToolDescriptor(String name, String description, Map<String, Object> inputSchema) {
    }

    record McpContentPart(String type, String text, Map<String, Object> data) {
    }

    record McpCallResult(boolean error, List<McpContentPart> content, Object structuredContent) {
    }
}
