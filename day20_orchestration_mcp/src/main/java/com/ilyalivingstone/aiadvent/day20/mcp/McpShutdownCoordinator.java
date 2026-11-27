package com.ilyalivingstone.aiadvent.day20.mcp;

import com.ilyalivingstone.aiadvent.day20.mcp.server.CompositionMcpServer;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.context.event.ContextClosedEvent;
import org.springframework.context.event.EventListener;
import org.springframework.stereotype.Component;

/**
 * Закрывает MCP-соединения до graceful shutdown веб-сервера.
 *
 * <p>Активная Streamable HTTP/SSE-сессия MCP-клиента держит запрос в Tomcat,
 * поэтому закрытие MCP-клиента и MCP-сервера выполняется на
 * {@link ContextClosedEvent}: веб-сервер после этого завершается штатно, без
 * ожидания таймаута graceful shutdown.</p>
 */
@Component
public class McpShutdownCoordinator {

    private static final Logger log = LoggerFactory.getLogger(McpShutdownCoordinator.class);

    private final McpClientService client;
    private final CompositionMcpServer server;

    public McpShutdownCoordinator(McpClientService client, CompositionMcpServer server) {
        this.client = client;
        this.server = server;
    }

    @EventListener(ContextClosedEvent.class)
    public void closeMcpBeforeWebShutdown() {
        try {
            client.close();
        } catch (RuntimeException error) {
            log.warn("Ошибка закрытия MCP-клиента при остановке: {}", error.getMessage());
        }
        try {
            server.close();
        } catch (RuntimeException error) {
            log.warn("Ошибка закрытия MCP-сервера при остановке: {}", error.getMessage());
        }
    }
}
