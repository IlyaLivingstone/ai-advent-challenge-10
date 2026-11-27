package com.ilyalivingstone.aiadvent.day20.orchestration.mcp.server;

import io.modelcontextprotocol.spec.McpSchema;
import java.util.List;

/**
 * Собственный MCP-сервер приложения (projects или crm).
 *
 * <p>Оба сервера живут в одном Spring Boot-процессе, но имеют отдельные
 * Streamable HTTP endpoints, отдельные {@code McpSyncServer} и отдельное
 * закрытие, поэтому lifecycle одного не влияет на другой.</p>
 */
public interface OwnMcpServer extends AutoCloseable {

    /** Логическое имя сервера в каталоге: {@code projects} или {@code crm}. */
    String serverId();

    /** Имя из serverInfo MCP ({@code projects-mcp-server}/{@code crm-mcp-server}). */
    String name();

    String endpoint();

    String version();

    List<McpSchema.Tool> tools();

    List<String> protocolVersions();

    @Override
    void close();
}
