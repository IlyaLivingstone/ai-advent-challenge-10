package com.ilyalivingstone.aiadvent.day20.mcp.server;

import org.springframework.boot.context.properties.ConfigurationProperties;

/** Параметры собственного MCP-сервера: имя, версия, endpoint и инструкции. */
@ConfigurationProperties(prefix = "app.mcp-server")
public class McpServerEndpointProperties {

    private String name = "composition-tools-server";
    private String version = "1.0.0";
    private String endpoint = "/mcp";
    private String instructions = "";

    public String getName() {
        return name;
    }

    public void setName(String name) {
        this.name = name;
    }

    public String getVersion() {
        return version;
    }

    public void setVersion(String version) {
        this.version = version;
    }

    public String getEndpoint() {
        return endpoint;
    }

    public void setEndpoint(String endpoint) {
        this.endpoint = endpoint;
    }

    public String getInstructions() {
        return instructions;
    }

    public void setInstructions(String instructions) {
        this.instructions = instructions;
    }

    /** Путь всегда начинается с "/" и не заканчивается лишним "/". */
    public String normalizedEndpoint() {
        String value = endpoint == null || endpoint.isBlank() ? "/mcp" : endpoint.strip();
        if (!value.startsWith("/")) {
            value = "/" + value;
        }
        while (value.length() > 1 && value.endsWith("/")) {
            value = value.substring(0, value.length() - 1);
        }
        return value;
    }
}
