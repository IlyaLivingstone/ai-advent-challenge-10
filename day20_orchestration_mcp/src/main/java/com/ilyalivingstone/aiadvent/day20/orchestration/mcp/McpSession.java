package com.ilyalivingstone.aiadvent.day20.orchestration.mcp;

import java.util.List;
import java.util.Map;

/**
 * Минимальная транспортно-независимая сессия MCP-клиента.
 *
 * <p>Абстракция отделяет SDK/транспорт от lifecycle-логики соединения, поэтому
 * каталог, routing и сценарий можно проверить без запуска внешнего процесса.</p>
 */
public interface McpSession extends AutoCloseable {

    McpServerInfo initialize();

    List<McpToolDescriptor> listTools();

    McpCallResult callTool(String remoteName, Map<String, Object> arguments);

    @Override
    void close();

    /** serverInfo из initialize. */
    record McpServerInfo(String name, String version, String protocolVersion,
                         String instructions, Map<String, Object> capabilities) {
    }

    /** Инструмент из tools/list: имя, описание и полная JSON Schema. */
    record McpToolDescriptor(String name, String description, Map<String, Object> inputSchema) {
    }

    /** Часть content результата tools/call. */
    record McpContentPart(String type, String text, Map<String, Object> data) {
    }

    /** Результат tools/call: isError, content и structuredContent. */
    record McpCallResult(boolean error, List<McpContentPart> content, Object structuredContent) {
    }
}
