package com.ilyalivingstone.aiadvent.day20.orchestration.mcp;

import com.ilyalivingstone.aiadvent.day20.ToolDefinition;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.regex.Pattern;

/**
 * Преобразует {@code tools/list} MCP-сервера в namespaced инструменты модели.
 *
 * <p>Правила контракта: полное имя — {@code mcp__<server>__<remoteTool>};
 * {@code remoteTool} обязан соответствовать {@code ^[A-Za-z0-9_-]+$}; дубликат
 * имени на одном сервере и превышение {@code max-tools} — отклонение с
 * причиной, остальные инструменты регистрируются.</p>
 */
public final class McpSchemaMapper {

    public static final String PREFIX = "mcp";
    public static final String SEPARATOR = "__";
    public static final int MAX_FUNCTION_NAME = 64;

    private static final Pattern REMOTE_TOOL_PATTERN = Pattern.compile("^[A-Za-z0-9_-]+$");

    private McpSchemaMapper() {
    }

    public static String namespacedName(String serverName, String remoteName) {
        return PREFIX + SEPARATOR + serverName + SEPARATOR + remoteName;
    }

    public static McpToolMapping map(String serverName, List<McpSession.McpToolDescriptor> tools,
                                     int maxTools) {
        String server = serverName == null ? "" : serverName.strip();
        List<McpToolBinding> bindings = new ArrayList<>();
        List<McpToolMapping.RejectedMcpTool> rejected = new ArrayList<>();
        Set<String> usedNames = new LinkedHashSet<>();
        Set<String> seenRemote = new LinkedHashSet<>();
        int limit = maxTools <= 0 ? Integer.MAX_VALUE : maxTools;
        List<McpSession.McpToolDescriptor> source = tools == null ? List.of() : tools;
        for (McpSession.McpToolDescriptor tool : source) {
            if (tool == null) {
                continue;
            }
            String remoteName = tool.name() == null ? "" : tool.name().strip();
            if (remoteName.isEmpty()) {
                rejected.add(new McpToolMapping.RejectedMcpTool(server, "", "пустое имя инструмента"));
                continue;
            }
            if (!REMOTE_TOOL_PATTERN.matcher(remoteName).matches()) {
                rejected.add(new McpToolMapping.RejectedMcpTool(server, remoteName,
                        "недопустимое имя: ожидается ^[A-Za-z0-9_-]+$"));
                continue;
            }
            if (!seenRemote.add(remoteName)) {
                rejected.add(new McpToolMapping.RejectedMcpTool(server, remoteName,
                        "дубликат имени в tools/list"));
                continue;
            }
            if (bindings.size() >= limit) {
                rejected.add(new McpToolMapping.RejectedMcpTool(server, remoteName,
                        "превышен лимит app.orchestration.max-tools=" + limit));
                continue;
            }
            String namespaced = namespacedName(server, remoteName);
            if (namespaced.length() > MAX_FUNCTION_NAME) {
                rejected.add(new McpToolMapping.RejectedMcpTool(server, remoteName,
                        "полное имя длиннее " + MAX_FUNCTION_NAME + " символов: " + namespaced));
                continue;
            }
            if (!usedNames.add(namespaced)) {
                rejected.add(new McpToolMapping.RejectedMcpTool(server, remoteName,
                        "дубликат полного имени " + namespaced));
                continue;
            }
            Map<String, Object> schema;
            try {
                schema = validateSchema(tool.inputSchema(), remoteName);
            } catch (IllegalArgumentException error) {
                rejected.add(new McpToolMapping.RejectedMcpTool(server, remoteName, error.getMessage()));
                continue;
            }
            String description = tool.description() == null || tool.description().isBlank()
                    ? "MCP-инструмент " + remoteName
                    : tool.description();
            ToolDefinition definition = new ToolDefinition(
                    namespaced, description, schema, ToolDefinition.ORIGIN_MCP, remoteName);
            bindings.add(new McpToolBinding(namespaced, server, remoteName, definition, schema));
        }
        return new McpToolMapping(bindings, rejected);
    }

    private static Map<String, Object> validateSchema(Map<String, Object> inputSchema, String toolName) {
        Map<String, Object> schema = inputSchema == null
                ? new LinkedHashMap<>()
                : new LinkedHashMap<>(inputSchema);
        Object type = schema.get("type");
        if (type != null && !"object".equals(String.valueOf(type))) {
            throw new IllegalArgumentException("схема должна иметь type=object, получено: " + type);
        }
        Object propertiesValue = schema.get("properties");
        Map<String, Object> properties = new LinkedHashMap<>();
        if (propertiesValue != null) {
            if (!(propertiesValue instanceof Map<?, ?> rawProperties)) {
                throw new IllegalArgumentException("properties должен быть JSON-объектом");
            }
            for (Map.Entry<?, ?> entry : rawProperties.entrySet()) {
                if (!(entry.getValue() instanceof Map<?, ?> propertySchema)) {
                    throw new IllegalArgumentException(
                            "схема свойства " + entry.getKey() + " должна быть JSON-объектом");
                }
                properties.put(String.valueOf(entry.getKey()), new LinkedHashMap<>(propertySchema));
            }
        }
        Object requiredValue = schema.get("required");
        List<String> required = new ArrayList<>();
        if (requiredValue != null) {
            if (!(requiredValue instanceof List<?> rawRequired)) {
                throw new IllegalArgumentException("required должен быть массивом строк");
            }
            boolean composedSchema = properties.isEmpty() && usesComposition(schema);
            for (Object item : rawRequired) {
                if (!(item instanceof String name) || name.isBlank()) {
                    throw new IllegalArgumentException("required должен содержать непустые строки");
                }
                if (!properties.containsKey(name) && !composedSchema) {
                    throw new IllegalArgumentException(
                            "required содержит поле без описания в properties: " + name);
                }
                if (!required.contains(name)) {
                    required.add(name);
                }
            }
        }
        schema.put("type", "object");
        schema.put("properties", properties);
        schema.put("required", required);
        if (toolName == null || toolName.isBlank()) {
            throw new IllegalArgumentException("пустое имя инструмента");
        }
        return schema;
    }

    /** Схема может описывать поля через $ref/allOf; тогда проверка membership неприменима. */
    private static boolean usesComposition(Map<String, Object> schema) {
        return schema.containsKey("$ref") || schema.containsKey("allOf")
                || schema.containsKey("anyOf") || schema.containsKey("oneOf")
                || schema.containsKey("$defs") || schema.containsKey("definitions");
    }
}
