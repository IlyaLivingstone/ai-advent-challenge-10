package com.ilyalivingstone.aiadvent.day16.mcp;

import com.ilyalivingstone.aiadvent.day16.SecretRedactor;
import io.modelcontextprotocol.client.McpClient;
import io.modelcontextprotocol.client.McpSyncClient;
import io.modelcontextprotocol.client.transport.HttpClientSseClientTransport;
import io.modelcontextprotocol.client.transport.HttpClientStreamableHttpTransport;
import io.modelcontextprotocol.client.transport.ServerParameters;
import io.modelcontextprotocol.client.transport.StdioClientTransport;
import io.modelcontextprotocol.json.McpJsonMapper;
import io.modelcontextprotocol.json.jackson3.JacksonMcpJsonMapper;
import io.modelcontextprotocol.spec.McpClientTransport;
import io.modelcontextprotocol.spec.McpSchema;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;
import tools.jackson.databind.json.JsonMapper;

/**
 * Реальная MCP-сессия поверх официального Java SDK. Здесь нет логики tool loop:
 * только транспорт, initialize, tools/list с пагинацией и callTool.
 */
@Component
public class SdkMcpSessionFactory implements McpSessionFactory {

    private static final Logger log = LoggerFactory.getLogger(SdkMcpSessionFactory.class);
    private static final int MAX_TOOL_PAGES = 10;

    private final JsonMapper jsonMapper;

    public SdkMcpSessionFactory(JsonMapper jsonMapper) {
        this.jsonMapper = jsonMapper;
    }

    @Override
    public McpSession open(McpServerProperties properties) {
        McpJsonMapper mcpJsonMapper = new JacksonMcpJsonMapper(jsonMapper);
        McpClientTransport transport = switch (properties.normalizedTransport()) {
            case "stdio" -> stdioTransport(properties, mcpJsonMapper);
            case "http", "streamable-http", "streamable_http" ->
                    HttpClientStreamableHttpTransport.builder(requireUrl(properties))
                            .httpRequestCustomizer(headerCustomizer(properties))
                            .build();
            case "sse" -> HttpClientSseClientTransport.builder(requireUrl(properties))
                    .httpRequestCustomizer(headerCustomizer(properties))
                    .build();
            default -> throw new IllegalStateException(
                    "Неизвестный MCP transport: " + properties.getTransport() + " (ожидается stdio, http или sse)");
        };
        McpSyncClient client = McpClient.sync(transport)
                .requestTimeout(properties.getRequestTimeout())
                .initializationTimeout(properties.getInitializationTimeout())
                .clientInfo(new McpSchema.Implementation("day16-mcp-agent", "1.0.0"))
                .build();
        return new SdkSession(client);
    }

    private McpClientTransport stdioTransport(McpServerProperties properties, McpJsonMapper mcpJsonMapper) {
        String command = properties.getCommand();
        if (command == null || command.isBlank()) {
            throw new IllegalStateException("app.mcp.command не задан для stdio-транспорта");
        }
        ServerParameters parameters = ServerParameters.builder(command)
                .args(properties.getArgs())
                .env(properties.getEnv())
                .build();
        StdioClientTransport transport = new StdioClientTransport(parameters, mcpJsonMapper);
        transport.setStdErrorHandler(line -> {
            if (line != null && !line.isBlank()) {
                String safe = SecretRedactor.redactText(line).strip();
                if (safe.length() > 300) {
                    safe = safe.substring(0, 300) + "…";
                }
                log.warn("MCP stderr: {}", safe);
            }
        });
        return transport;
    }

    /** Дополнительные заголовки (например, Authorization) для HTTP/SSE MCP-серверов. */
    private static io.modelcontextprotocol.client.transport.customizer.McpSyncHttpClientRequestCustomizer
            headerCustomizer(McpServerProperties properties) {
        return (builder, method, uri, body, context) -> properties.getHeaders()
                .forEach((name, value) -> {
                    if (name != null && !name.isBlank() && value != null) {
                        builder.header(name, value);
                    }
                });
    }

    private String requireUrl(McpServerProperties properties) {
        if (properties.getUrl() == null || properties.getUrl().isBlank()) {
            throw new IllegalStateException("app.mcp.url не задан для HTTP-транспорта");
        }
        return properties.getUrl().strip();
    }

    private static final class SdkSession implements McpSession {

        private final McpSyncClient client;

        private SdkSession(McpSyncClient client) {
            this.client = client;
        }

        @Override
        public McpServerInfo initialize() {
            McpSchema.InitializeResult result = client.initialize();
            McpSchema.Implementation server = result.serverInfo();
            return new McpServerInfo(
                    server == null ? "" : server.name(),
                    server == null ? "" : server.version(),
                    result.protocolVersion(),
                    result.instructions(),
                    capabilities(result.capabilities())
            );
        }

        @Override
        public List<McpToolDescriptor> listTools() {
            List<McpToolDescriptor> tools = new ArrayList<>();
            String cursor = null;
            for (int page = 0; page < MAX_TOOL_PAGES; page++) {
                McpSchema.ListToolsResult result = cursor == null ? client.listTools() : client.listTools(cursor);
                if (result != null && result.tools() != null) {
                    for (McpSchema.Tool tool : result.tools()) {
                        tools.add(new McpToolDescriptor(tool.name(), tool.description(), tool.inputSchema()));
                    }
                }
                cursor = result == null ? null : result.nextCursor();
                if (cursor == null || cursor.isBlank()) {
                    break;
                }
            }
            return tools;
        }

        @Override
        public McpCallResult callTool(String remoteName, Map<String, Object> arguments) {
            McpSchema.CallToolResult result = client.callTool(new McpSchema.CallToolRequest(
                    remoteName, arguments == null ? Map.of() : arguments));
            List<McpContentPart> parts = new ArrayList<>();
            if (result.content() != null) {
                for (McpSchema.Content content : result.content()) {
                    parts.add(toPart(content));
                }
            }
            return new McpCallResult(Boolean.TRUE.equals(result.isError()), List.copyOf(parts),
                    result.structuredContent());
        }

        @Override
        public void close() {
            try {
                client.closeGracefully();
            } catch (RuntimeException error) {
                log.warn("Не удалось корректно закрыть MCP-клиент: {}", error.getMessage());
                try {
                    client.close();
                } catch (RuntimeException ignored) {
                    // сессия уже закрыта
                }
            }
        }

        private static Map<String, Object> capabilities(McpSchema.ServerCapabilities capabilities) {
            Map<String, Object> view = new LinkedHashMap<>();
            if (capabilities == null) {
                return view;
            }
            if (capabilities.tools() != null) {
                view.put("tools", Map.of("listChanged",
                        Boolean.TRUE.equals(capabilities.tools().listChanged())));
            }
            if (capabilities.resources() != null) {
                view.put("resources", Map.of(
                        "subscribe", Boolean.TRUE.equals(capabilities.resources().subscribe()),
                        "listChanged", Boolean.TRUE.equals(capabilities.resources().listChanged())));
            }
            if (capabilities.prompts() != null) {
                view.put("prompts", Map.of("listChanged",
                        Boolean.TRUE.equals(capabilities.prompts().listChanged())));
            }
            if (capabilities.logging() != null) {
                view.put("logging", true);
            }
            if (capabilities.completions() != null) {
                view.put("completions", true);
            }
            return view;
        }

        private static McpContentPart toPart(McpSchema.Content content) {
            if (content instanceof McpSchema.TextContent text) {
                return new McpContentPart("text", text.text(), Map.of());
            }
            if (content instanceof McpSchema.ImageContent image) {
                Map<String, Object> data = new LinkedHashMap<>();
                data.put("mimeType", image.mimeType());
                data.put("base64Length", image.data() == null ? 0 : image.data().length());
                return new McpContentPart("image", null, data);
            }
            if (content instanceof McpSchema.AudioContent audio) {
                Map<String, Object> data = new LinkedHashMap<>();
                data.put("mimeType", audio.mimeType());
                data.put("base64Length", audio.data() == null ? 0 : audio.data().length());
                return new McpContentPart("audio", null, data);
            }
            if (content instanceof McpSchema.EmbeddedResource embedded) {
                Map<String, Object> data = new LinkedHashMap<>();
                String text = null;
                if (embedded.resource() != null) {
                    data.put("uri", embedded.resource().uri());
                    data.put("mimeType", embedded.resource().mimeType());
                    if (embedded.resource() instanceof McpSchema.TextResourceContents textResource) {
                        text = textResource.text();
                    }
                }
                return new McpContentPart("resource", text, data);
            }
            if (content instanceof McpSchema.ResourceLink link) {
                Map<String, Object> data = new LinkedHashMap<>();
                data.put("uri", link.uri());
                data.put("name", link.name());
                data.put("mimeType", link.mimeType());
                return new McpContentPart("resource_link", link.uri(), data);
            }
            return new McpContentPart(content.type(), content.toString(), Map.of());
        }
    }
}
