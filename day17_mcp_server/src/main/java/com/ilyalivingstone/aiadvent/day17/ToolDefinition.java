package com.ilyalivingstone.aiadvent.day17;

import java.util.LinkedHashMap;
import java.util.Map;

/**
 * Описание инструмента, которое одновременно уходит в модель и показывается в UI.
 * Для локальных инструментов {@code origin=local}, для MCP — {@code origin=mcp},
 * а {@code remoteName} хранит исходное имя инструмента на MCP-сервере.
 */
public record ToolDefinition(String name, String description, Map<String, Object> parameters,
                             String origin, String remoteName) {

    public static final String ORIGIN_LOCAL = "local";
    public static final String ORIGIN_MCP = "mcp";

    public ToolDefinition(String name, String description, Map<String, Object> parameters) {
        this(name, description, parameters, ORIGIN_LOCAL, null);
    }

    public ToolDefinition {
        if (origin == null || origin.isBlank()) {
            origin = ORIGIN_LOCAL;
        }
        parameters = parameters == null ? Map.of() : parameters;
    }

    public boolean mcp() {
        return ORIGIN_MCP.equals(origin);
    }

    /** Тело функции для OpenAI-совместимого tools[] — только контракт модели. */
    public Map<String, Object> toOpenAi() {
        Map<String, Object> function = new LinkedHashMap<>();
        function.put("name", name);
        function.put("description", description == null ? "" : description);
        function.put("parameters", parameters);
        Map<String, Object> tool = new LinkedHashMap<>();
        tool.put("type", "function");
        tool.put("function", function);
        return tool;
    }

    /** Представление для UI/API со сведениями об источнике. */
    public Map<String, Object> toView() {
        Map<String, Object> view = new LinkedHashMap<>();
        view.put("name", name);
        view.put("description", description);
        view.put("origin", origin);
        view.put("remoteName", remoteName);
        view.put("parameters", parameters);
        return view;
    }
}
