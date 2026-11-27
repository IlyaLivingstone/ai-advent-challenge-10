package com.ilyalivingstone.aiadvent.day20.orchestration.mcp.server.crm;

import com.ilyalivingstone.aiadvent.day20.orchestration.mcp.server.OwnMcpServer;
import io.modelcontextprotocol.server.McpSyncServer;
import io.modelcontextprotocol.server.transport.HttpServletStreamableServerTransportProvider;
import io.modelcontextprotocol.spec.McpSchema;
import jakarta.annotation.PreDestroy;
import java.util.List;

/**
 * Собственный MCP-сервер crm на Streamable HTTP endpoint {@code /mcp/crm}.
 * Закрывается независимо от projects-сервера.
 */
public class CrmMcpServer implements OwnMcpServer {

    private final HttpServletStreamableServerTransportProvider transportProvider;
    private final McpSyncServer server;
    private final CrmMcpServerProperties properties;
    private final List<McpSchema.Tool> tools;
    private final CrmMcpTools toolHandlers;

    public CrmMcpServer(HttpServletStreamableServerTransportProvider transportProvider,
                        McpSyncServer server,
                        CrmMcpServerProperties properties,
                        CrmMcpTools toolHandlers) {
        this.transportProvider = transportProvider;
        this.server = server;
        this.properties = properties;
        this.toolHandlers = toolHandlers;
        this.tools = toolHandlers.definitions();
    }

    public HttpServletStreamableServerTransportProvider transportProvider() {
        return transportProvider;
    }

    public McpSyncServer server() {
        return server;
    }

    public CrmMcpTools toolHandlers() {
        return toolHandlers;
    }

    @Override
    public String serverId() {
        return com.ilyalivingstone.aiadvent.day20.orchestration.config.McpServerNames.CRM;
    }

    @Override
    public String name() {
        return properties.getName();
    }

    @Override
    public String endpoint() {
        return properties.normalizedEndpoint();
    }

    @Override
    public String version() {
        return properties.getVersion();
    }

    @Override
    public List<McpSchema.Tool> tools() {
        return tools;
    }

    @Override
    public List<String> protocolVersions() {
        return transportProvider.protocolVersions();
    }

    @Override
    @PreDestroy
    public void close() {
        try {
            server.closeGracefully();
        } catch (RuntimeException ignored) {
            // сервер уже закрыт
        }
        try {
            transportProvider.closeGracefully().block();
        } catch (RuntimeException ignored) {
            // транспорт уже закрыт
        }
    }
}
