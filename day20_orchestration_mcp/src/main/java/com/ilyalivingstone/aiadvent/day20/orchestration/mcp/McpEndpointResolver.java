package com.ilyalivingstone.aiadvent.day20.orchestration.mcp;

import com.ilyalivingstone.aiadvent.day20.orchestration.config.OrchestrationProperties;
import com.ilyalivingstone.aiadvent.day20.LocalServer;
import com.ilyalivingstone.aiadvent.day20.orchestration.mcp.server.OwnMcpServer;
import java.util.List;
import org.springframework.stereotype.Component;

/**
 * Вычисляет адрес MCP-сервера для MCP-клиента.
 *
 * <p>Явный {@code app.orchestration.servers.<server>.url} перекрывает всё.
 * Для {@code kind=own} URL собирается из фактического порта приложения и
 * endpoint'а собственного MCP-сервера. Явный
 * {@code app.orchestration.servers.<server>.endpoint} — override (тестовый стаб).</p>
 */
@Component("orchestrationMcpEndpointResolver")
public class McpEndpointResolver {

    private final LocalServer localServer;
    private final List<OwnMcpServer> ownServers;

    public McpEndpointResolver(LocalServer localServer, List<OwnMcpServer> ownServers) {
        this.localServer = localServer;
        this.ownServers = ownServers == null ? List.of() : ownServers;
    }

    public String resolve(String serverName, OrchestrationProperties.ServerProperties properties) {
        String configured = properties == null ? null : properties.getUrl();
        if (configured != null && !configured.isBlank() && !"self".equalsIgnoreCase(configured.strip())) {
            return configured.strip();
        }
        if (properties != null && properties.own()) {
            String path = endpointPath(serverName, properties);
            if (path == null || path.isBlank()) {
                throw new IllegalStateException(
                        "Не задан endpoint собственного MCP-сервера '" + serverName + "'");
            }
            return localServer.baseUrl() + path;
        }
        throw new IllegalStateException("app.orchestration.servers." + serverName
                + ".url не задан для HTTP-транспорта");
    }

    /** Путь endpoint'а для kind=own; для external без override — null. */
    public String endpointPath(String serverName, OrchestrationProperties.ServerProperties properties) {
        String configured = properties == null ? null : properties.getEndpoint();
        if (configured != null && !configured.isBlank()) {
            return normalizePath(configured);
        }
        if (properties == null || !properties.own()) {
            return null;
        }
        for (OwnMcpServer server : ownServers) {
            if (server.serverId().equals(serverName)) {
                return normalizePath(server.endpoint());
            }
        }
        return null;
    }

    public static String normalizePath(String path) {
        String value = path == null || path.isBlank() ? "/mcp" : path.strip();
        if (!value.startsWith("/")) {
            value = "/" + value;
        }
        while (value.length() > 1 && value.endsWith("/")) {
            value = value.substring(0, value.length() - 1);
        }
        return value;
    }
}
