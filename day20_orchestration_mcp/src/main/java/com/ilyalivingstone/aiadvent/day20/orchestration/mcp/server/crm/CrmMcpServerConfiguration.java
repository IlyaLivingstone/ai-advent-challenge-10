package com.ilyalivingstone.aiadvent.day20.orchestration.mcp.server.crm;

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
 * Поднимает настоящий MCP-сервер crm на официальном Java SDK 2.2.0.
 *
 * <p>Транспорт — Streamable HTTP на отдельном servlet endpoint {@code /mcp/crm}.
 * Сервер имеет собственный {@link McpSyncServer} и собственное закрытие.</p>
 */
@Configuration
@EnableConfigurationProperties(CrmMcpServerProperties.class)
public class CrmMcpServerConfiguration {

    @Bean
    public CrmMcpServer crmMcpServer(JsonMapper jsonMapper,
                                     CrmMcpServerProperties properties,
                                     CrmMcpTools tools) {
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
        return new CrmMcpServer(transport, server, properties, tools);
    }

    @Bean
    public ServletRegistrationBean<HttpServletStreamableServerTransportProvider> crmMcpServlet(
            CrmMcpServer crmMcpServer) {
        ServletRegistrationBean<HttpServletStreamableServerTransportProvider> registration =
                new ServletRegistrationBean<>(crmMcpServer.transportProvider(),
                        crmMcpServer.endpoint());
        registration.setName("crmMcpServlet");
        registration.setLoadOnStartup(1);
        registration.setAsyncSupported(true);
        return registration;
    }
}
