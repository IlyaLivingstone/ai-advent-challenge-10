package com.ilyalivingstone.aiadvent.day20.orchestration.config;

/** Имена MCP-серверов, участвующих в оркестрации Day 20. */
public final class McpServerNames {

    public static final String PROJECTS = "projects";
    public static final String CRM = "crm";
    public static final String FILESYSTEM = "filesystem";

    private McpServerNames() {
    }

    public static boolean known(String name) {
        return PROJECTS.equals(name) || CRM.equals(name) || FILESYSTEM.equals(name);
    }
}
