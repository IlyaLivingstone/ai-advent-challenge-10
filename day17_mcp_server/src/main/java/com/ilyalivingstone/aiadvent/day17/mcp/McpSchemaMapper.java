package com.ilyalivingstone.aiadvent.day17.mcp;

import com.ilyalivingstone.aiadvent.day17.ToolDefinition;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.ArrayList;
import java.util.HexFormat;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

/**
 * Преобразует tools/list MCP-сервера в инструменты модели.
 *
 * <p>Правила:
 * <ul>
 *   <li>namespace: {@code mcp__<server>__<tool>}, недопустимые символы заменяются на {@code _};</li>
 *   <li>имя функции не длиннее 64 символов (ограничение OpenAI function name);</li>
 *   <li>схема проверяется: type=object, properties — объект, required — список известных полей;</li>
 *   <li>инструменты с некорректной схемой не попадают в модель и фиксируются как rejected.</li>
 * </ul>
 */
public final class McpSchemaMapper {

    public static final String PREFIX = "mcp";
    public static final String SEPARATOR = "__";
    public static final int MAX_FUNCTION_NAME = 64;

    private McpSchemaMapper() {
    }

    public static McpToolMapping map(String serverName, List<McpSession.McpToolDescriptor> tools, int maxTools) {
        String cleanServer = sanitizeComponent(serverName, "mcp");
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
                rejected.add(new McpToolMapping.RejectedMcpTool("", "пустое имя инструмента"));
                continue;
            }
            if (!seenRemote.add(remoteName)) {
                rejected.add(new McpToolMapping.RejectedMcpTool(remoteName, "дубликат имени в tools/list"));
                continue;
            }
            if (bindings.size() >= limit) {
                rejected.add(new McpToolMapping.RejectedMcpTool(remoteName,
                        "превышен лимит app.mcp.max-tools=" + limit));
                continue;
            }
            Map<String, Object> schema;
            try {
                schema = validateSchema(tool.inputSchema(), remoteName);
            } catch (IllegalArgumentException error) {
                rejected.add(new McpToolMapping.RejectedMcpTool(remoteName, error.getMessage()));
                continue;
            }
            String namespaced = uniqueName(cleanServer, remoteName, usedNames);
            if (namespaced == null) {
                rejected.add(new McpToolMapping.RejectedMcpTool(remoteName,
                        "не удалось построить уникальное namespace-имя"));
                continue;
            }
            usedNames.add(namespaced);
            String description = tool.description() == null || tool.description().isBlank()
                    ? "MCP-инструмент " + remoteName
                    : tool.description();
            ToolDefinition definition = new ToolDefinition(
                    namespaced, description, schema, ToolDefinition.ORIGIN_MCP, remoteName);
            bindings.add(new McpToolBinding(namespaced, cleanServer, remoteName, definition, schema));
        }
        return new McpToolMapping(List.copyOf(bindings), List.copyOf(rejected));
    }

    public static String namespace(String serverName, String remoteName) {
        String cleanServer = sanitizeComponent(serverName, "mcp");
        return uniqueName(cleanServer, remoteName, Set.of());
    }

    static String sanitizeComponent(String value, String fallback) {
        if (value == null) {
            return fallback;
        }
        String sanitized = value.strip().replaceAll("[^A-Za-z0-9_-]", "_");
        return sanitized.isEmpty() ? fallback : sanitized;
    }

    private static String uniqueName(String server, String remoteName, Set<String> used) {
        String cleanTool = sanitizeComponent(remoteName, "tool");
        String prefix = PREFIX + SEPARATOR + server + SEPARATOR;
        String candidate = prefix + cleanTool;
        if (candidate.length() > MAX_FUNCTION_NAME) {
            int hashLength = 6;
            int keep = Math.max(1, MAX_FUNCTION_NAME - prefix.length() - hashLength - 1);
            String shortened = cleanTool.length() > keep ? cleanTool.substring(0, keep) : cleanTool;
            candidate = prefix + shortened + "_" + shortHash(remoteName);
        }
        if (candidate.length() > MAX_FUNCTION_NAME) {
            return null;
        }
        if (!used.contains(candidate)) {
            return candidate;
        }
        for (int suffix = 2; suffix < 100; suffix++) {
            String withSuffix = candidate + "_" + suffix;
            if (withSuffix.length() <= MAX_FUNCTION_NAME && !used.contains(withSuffix)) {
                return withSuffix;
            }
        }
        return null;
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

    private static String shortHash(String value) {
        try {
            byte[] digest = MessageDigest.getInstance("SHA-256").digest(value.getBytes(StandardCharsets.UTF_8));
            return HexFormat.of().formatHex(digest).substring(0, 6).toLowerCase(Locale.ROOT);
        } catch (NoSuchAlgorithmException error) {
            return Integer.toHexString(value.hashCode());
        }
    }
}
