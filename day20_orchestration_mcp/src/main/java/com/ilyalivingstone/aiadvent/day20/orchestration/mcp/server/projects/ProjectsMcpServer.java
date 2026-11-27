package com.ilyalivingstone.aiadvent.day20.orchestration.mcp.server.projects;

import com.ilyalivingstone.aiadvent.day20.orchestration.mcp.server.OwnMcpServer;
import io.modelcontextprotocol.server.McpSyncServer;
import io.modelcontextprotocol.server.transport.HttpServletStreamableServerTransportProvider;
import io.modelcontextprotocol.spec.McpSchema;
import jakarta.annotation.PreDestroy;
import java.util.List;

/**
 * Собственный MCP-сервер projects на Streamable HTTP endpoint {@code /mcp/projects}.
 * Закрывается независимо от crm-сервера.
 */
public class ProjectsMcpServer implements OwnMcpServer {

    private final HttpServletStreamableServerTransportProvider transportProvider;
    private final McpSyncServer server;
    private final ProjectsMcpServerProperties properties;
    private final List<McpSchema.Tool> tools;
    private final ProjectsMcpTools toolHandlers;

    public ProjectsMcpServer(HttpServletStreamableServerTransportProvider transportProvider,
                             McpSyncServer server,
                             ProjectsMcpServerProperties properties,
                             ProjectsMcpTools toolHandlers) {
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

    public ProjectsMcpTools toolHandlers() {
        return toolHandlers;
    }

    @Override
    public String serverId() {
        return com.ilyalivingstone.aiadvent.day20.orchestration.config.McpServerNames.PROJECTS;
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
