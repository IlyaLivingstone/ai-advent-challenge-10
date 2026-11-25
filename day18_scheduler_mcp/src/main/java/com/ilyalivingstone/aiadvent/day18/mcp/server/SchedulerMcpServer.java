package com.ilyalivingstone.aiadvent.day18.mcp.server;

import io.modelcontextprotocol.server.McpSyncServer;
import io.modelcontextprotocol.server.transport.HttpServletStreamableServerTransportProvider;
import io.modelcontextprotocol.spec.McpSchema;
import java.util.List;

/**
 * Собственный MCP-сервер Day 18: Streamable HTTP endpoint плюс зарегистрированные
 * инструменты. Закрывается при остановке приложения вместе с транспортом.
 */
public class SchedulerMcpServer implements AutoCloseable {

    private final HttpServletStreamableServerTransportProvider transportProvider;
    private final McpSyncServer server;
    private final McpServerEndpointProperties properties;
    private final List<McpSchema.Tool> tools;

    public SchedulerMcpServer(HttpServletStreamableServerTransportProvider transportProvider,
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
