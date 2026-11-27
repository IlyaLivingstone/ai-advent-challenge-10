package com.ilyalivingstone.aiadvent.day20.mcp;

import com.ilyalivingstone.aiadvent.day20.LocalServer;
import com.ilyalivingstone.aiadvent.day20.mcp.server.McpServerEndpointProperties;
import org.springframework.stereotype.Component;

/**
 * Вычисляет URL MCP-сервера для MCP-клиента.
 *
 * <p>Если {@code app.mcp.url} пуст (или равен {@code self}), клиент подключается
 * к собственному MCP-серверу этого приложения. Фактический порт берётся из
 * {@link LocalServer}, поэтому схема работает и при {@code server.port=0}.</p>
 */
@Component
public class McpEndpointResolver {

    private final LocalServer localServer;
    private final McpServerEndpointProperties serverProperties;

    public McpEndpointResolver(LocalServer localServer, McpServerEndpointProperties serverProperties) {
        this.localServer = localServer;
        this.serverProperties = serverProperties;
    }

    public String resolve(McpServerProperties clientProperties) {
        String configured = clientProperties == null ? null : clientProperties.getUrl();
        if (configured != null && !configured.isBlank() && !"self".equalsIgnoreCase(configured.strip())) {
            return configured.strip();
        }
        return selfUrl();
    }

    public String selfUrl() {
        return localServer.baseUrl() + serverProperties.normalizedEndpoint();
    }
}
