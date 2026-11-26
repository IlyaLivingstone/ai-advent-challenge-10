package com.ilyalivingstone.aiadvent.day19.mcp.server;

import io.modelcontextprotocol.server.McpSyncServer;
import io.modelcontextprotocol.server.transport.HttpServletStreamableServerTransportProvider;
import io.modelcontextprotocol.spec.McpSchema;
import java.util.List;

/**
 * Собственный MCP-сервер Day 19: Streamable HTTP endpoint /mcp плюс
 * зарегистрированные инструменты композиции. Закрывается при остановке
 * приложения вместе с транспортом.
 */
public class CompositionMcpServer implements AutoCloseable {

    private final HttpServletStreamableServerTransportProvider transportProvider;
    private final McpSyncServer server;
    private final McpServerEndpointProperties properties;
    private final List<McpSchema.Tool> tools;

    public CompositionMcpServer(HttpServletStreamableServerTransportProvider transportProvider,
                                McpSyncServer server,
                                McpServerEndpointProperties properties,
                                List<McpSchema.Tool> tools) {
        this.transportProvider = transportProvider;
        this.server = server;
        this.properties = properties;
        this.tools = List.copyOf(tools);
    }

    public HttpServletStreamableServerTransportProvider transportProvider() {
        return transportProvider;
    }

    public McpSyncServer server() {
        return server;
    }

    public String endpoint() {
        return properties.normalizedEndpoint();
    }

    public String name() {
        return properties.getName();
    }

    public String version() {
        return properties.getVersion();
    }

    public String instructions() {
        return properties.getInstructions();
    }

    public List<McpSchema.Tool> tools() {
        return tools;
    }

    public List<String> protocolVersions() {
        return transportProvider.protocolVersions();
    }

    @Override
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
