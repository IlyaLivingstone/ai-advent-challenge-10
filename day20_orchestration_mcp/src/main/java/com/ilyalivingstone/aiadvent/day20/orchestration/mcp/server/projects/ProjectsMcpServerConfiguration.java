package com.ilyalivingstone.aiadvent.day20.orchestration.mcp.server.projects;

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
 * Поднимает настоящий MCP-сервер projects на официальном Java SDK 2.2.0.
 *
 * <p>Транспорт — Streamable HTTP на отдельном servlet endpoint
 * {@code /mcp/projects}; servlet регистрируется отдельно от DispatcherServlet,
 * поэтому MCP-протокол не смешивается с REST API и UI.</p>
 */
@Configuration
@EnableConfigurationProperties(ProjectsMcpServerProperties.class)
public class ProjectsMcpServerConfiguration {

    @Bean
    public ProjectsMcpServer projectsMcpServer(JsonMapper jsonMapper,
                                               ProjectsMcpServerProperties properties,
                                               ProjectsMcpTools tools) {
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
        return new ProjectsMcpServer(transport, server, properties, tools);
    }

    @Bean
    public ServletRegistrationBean<HttpServletStreamableServerTransportProvider> projectsMcpServlet(
            ProjectsMcpServer projectsMcpServer) {
        ServletRegistrationBean<HttpServletStreamableServerTransportProvider> registration =
                new ServletRegistrationBean<>(projectsMcpServer.transportProvider(),
                        projectsMcpServer.endpoint());
        registration.setName("projectsMcpServlet");
        registration.setLoadOnStartup(1);
        registration.setAsyncSupported(true);
        return registration;
    }
}
