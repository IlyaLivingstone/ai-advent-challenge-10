package com.ilyalivingstone.aiadvent.day20.orchestration.mcp.server.projects;

import org.springframework.boot.context.properties.ConfigurationProperties;

/** Параметры собственного MCP-сервера projects: имя, версия, endpoint, инструкции. */
@ConfigurationProperties(prefix = "app.mcp-server.projects")
public class ProjectsMcpServerProperties {

    private String name = "projects-mcp-server";
    private String version = "1.0.0";
    private String endpoint = "/mcp/projects";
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

    public String normalizedEndpoint() {
        String value = endpoint == null || endpoint.isBlank() ? "/mcp/projects" : endpoint.strip();
        if (!value.startsWith("/")) {
            value = "/" + value;
        }
        while (value.length() > 1 && value.endsWith("/")) {
            value = value.substring(0, value.length() - 1);
        }
        return value;
    }
}
