package com.ilyalivingstone.aiadvent.day18.mcp.server;

import io.modelcontextprotocol.json.McpJsonMapper;
import io.modelcontextprotocol.json.jackson3.JacksonMcpJsonMapper;
import io.modelcontextprotocol.server.McpServer;
import io.modelcontextprotocol.server.McpSyncServer;
import io.modelcontextprotocol.server.transport.HttpServletStreamableServerTransportProvider;
import io.modelcontextprotocol.spec.McpSchema;
import org.springframework.boot.context.properties.EnableConfigurationProperties;
import org.springframework.boot.web.servlet.ServletRegistrationBean;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import tools.jackson.databind.json.JsonMapper;

/**
 * Поднимает настоящий MCP-сервер на официальном Java SDK 2.2.0.
 *
 * <p>Транспорт — Streamable HTTP на отдельном servlet endpoint (по умолчанию
 * {@code /mcp}) внутри того же Spring Boot-приложения. Servlet регистрируется
 * отдельно от DispatcherServlet, поэтому MCP-протокол не смешивается с REST
 * API и UI.</p>
 */
@Configuration
@EnableConfigurationProperties(McpServerEndpointProperties.class)
public class SchedulerMcpServerConfiguration {

    @Bean
    public SchedulerMcpServer schedulerMcpServer(JsonMapper jsonMapper,
                                     McpServerEndpointProperties properties,
                                     SchedulerMcpTools tools) {
        McpJsonMapper mcpJsonMapper = new JacksonMcpJsonMapper(jsonMapper);
        HttpServletStreamableServerTransportProvider transport =
                HttpServletStreamableServerTransportProvider.builder()
                        .jsonMapper(mcpJsonMapper)
                        .mcpEndpoint(properties.normalizedEndpoint())
                        .build();
        McpSyncServer server = McpServer.sync(transport)
                .serverInfo(new McpSchema.Implementation(properties.getName(), properties.getVersion()))
                .instructions(properties.getInstructions())
                .capabilities(McpSchema.ServerCapabilities.builder().tools(false).build())
                .tools(tools.specifications())
                .build();
        return new SchedulerMcpServer(transport, server, properties, tools.definitions());
    }

    @Bean
    public ServletRegistrationBean<HttpServletStreamableServerTransportProvider> schedulerMcpServlet(
            SchedulerMcpServer schedulerMcpServer) {
        ServletRegistrationBean<HttpServletStreamableServerTransportProvider> registration =
                new ServletRegistrationBean<>(schedulerMcpServer.transportProvider(), schedulerMcpServer.endpoint());
        registration.setName("schedulerMcpServer");
        registration.setLoadOnStartup(1);
        registration.setAsyncSupported(true);
        return registration;
    }
}
