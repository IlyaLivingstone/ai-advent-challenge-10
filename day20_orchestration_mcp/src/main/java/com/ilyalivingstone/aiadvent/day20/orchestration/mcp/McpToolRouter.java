package com.ilyalivingstone.aiadvent.day20.orchestration.mcp;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import org.springframework.stereotype.Component;
/**
 * Маршрутизация вызова по namespaced-имени в конкретное MCP-соединение.
 *
 * <p>Порядок проверок (§7.1 DESIGN): формат имени → известный сервер →
 * состояние READY (до поиска в каталоге, поэтому вызов снятого после shutdown
 * инструмента даёт unavailable, а не «не зарегистрирован») → binding →
 * фактический {@code tools/call}. Fallback на другой сервер невозможен:
 * сервер и remoteName берутся из имени и binding.</p>
 */
public class McpToolRouter {
    private final OrchestratedToolCatalog catalog;
    private final Map<String, McpConnection> connections;
    public McpToolRouter(OrchestratedToolCatalog catalog, Map<String, McpConnection> connections) {
        this.catalog = catalog;
        this.connections = connections;
    }
    public ToolCallOutcome route(String namespacedName, Map<String, Object> arguments) {
        long started = System.nanoTime();
        Map<String, Object> args = arguments == null ? Map.of() : new LinkedHashMap<>(arguments);
        String name = namespacedName == null ? "" : namespacedName.strip();
        ParsedName parsed = ParsedName.parse(name);
        if (parsed == null) {
            return outcome(false, true, false, null, null, name, args, null, List.of(), null,
                    "Некорректное имя MCP-инструмента: " + namespacedName, started);
        }
        McpConnection connection = connections.get(parsed.server());
        if (connection == null) {
            return outcome(false, true, false, parsed.server(), parsed.remoteName(), name, args,
                    null, List.of(), null, "Неизвестный MCP-сервер: " + parsed.server(), started);
        }
        McpConnectionState state = connection.state();
        if (state != McpConnectionState.READY) {
            return unavailable(parsed, args, name, connection, started, null);
        }
        Optional<McpToolBinding> binding = catalog.find(name);
        if (binding.isEmpty()) {
            return outcome(false, true, false, parsed.server(), parsed.remoteName(), name, args,
                    null, List.of(), null, "Инструмент '" + parsed.remoteName()
                            + "' не зарегистрирован на сервере '" + parsed.server() + "'", started);
        }
        McpToolBinding resolved = binding.get();
        try {
            McpSession.McpCallResult result = connection.invoke(resolved, args);
            return mapResult(resolved, args, result, started);
        } catch (RuntimeException error) {
            return unavailable(parsed, args, name, connection, started, error);
        }
    }
    private ToolCallOutcome mapResult(McpToolBinding binding, Map<String, Object> args,
                                      McpSession.McpCallResult result, long started) {
        List<String> texts = new ArrayList<>();
        for (McpSession.McpContentPart part : result.content()) {
            if (part.text() != null) {
                texts.add(part.text());
            }
        }
        String text = String.join("\n", texts);
        List<Map<String, Object>> content = ToolCallOutcome.contentView(result.content());
        Map<String, Object> structured = normalizeStructured(result.structuredContent());
        if (result.error()) {
            String error = text.isBlank() ? "MCP tool вернул isError=true" : text;
            return outcome(false, true, false, binding.serverName(), binding.remoteName(),
                    binding.namespacedName(), args, text, content, structured, error, started);
        }
        return outcome(true, false, false, binding.serverName(), binding.remoteName(),
                binding.namespacedName(), args, text, content, structured, null, started);
    }
    private ToolCallOutcome unavailable(ParsedName parsed, Map<String, Object> args, String name,
                                        McpConnection connection, long started, RuntimeException error) {
        McpConnectionState state = connection.state();
        String reason = connection.lastError();
        if (reason == null || reason.isBlank()) {
            reason = error == null ? null : error.getMessage();
        }
        if (reason == null || reason.isBlank()) {
            reason = defaultReason(state);
        }
        String message = "MCP-сервер '" + parsed.server() + "' недоступен (state="
                + state + "): " + reason;
        return outcome(false, true, true, parsed.server(), parsed.remoteName(), name, args,
                null, List.of(), null, message, started);
    }
    /** Не-Map structuredContent оборачивается в {"value": ...} по контракту. */
    @SuppressWarnings("unchecked")
    private static Map<String, Object> normalizeStructured(Object structuredContent) {
        if (structuredContent == null) {
            return null;
        }
        if (structuredContent instanceof Map<?, ?> map) {
            return (Map<String, Object>) map;
        }
        Map<String, Object> wrapped = new LinkedHashMap<>();
        wrapped.put("value", structuredContent);
        return wrapped;
    }
    private static String defaultReason(McpConnectionState state) {
        return switch (state) {
            case CLOSED -> "соединение закрыто через shutdown";
            case DISABLED -> "соединение отключено конфигурацией";
            case IDLE -> "автоподключение выключено";
            case CONNECTING -> "идёт подключение";
            case FAILED -> "подключение не удалось";
            case READY -> "";
        };
    }
    private static ToolCallOutcome outcome(boolean ok, boolean isError, boolean unavailable,
                                           String server, String tool, String namespacedName,
                                           Map<String, Object> args, String text,
                                           List<Map<String, Object>> content,
                                           Map<String, Object> structuredContent,
                                           String error, long startedNanos) {
        long durationMs = Math.max(0, (System.nanoTime() - startedNanos) / 1_000_000L);
        return new ToolCallOutcome(ok, isError, unavailable, server, tool, namespacedName, args,
                text, content, structuredContent, error, durationMs);
    }
    /** Разобранное имя {@code mcp__<server>__<remoteTool>}. */
    private record ParsedName(String server, String remoteName) {
        private static final String PREFIX = "mcp__";
        private static ParsedName parse(String name) {
            if (name == null || !name.startsWith(PREFIX)) {
                return null;
            }
            String rest = name.substring(PREFIX.length());
            int separator = rest.indexOf("__");
            if (separator <= 0 || separator >= rest.length() - 2) {
                return null;
            }
            String server = rest.substring(0, separator);
            String remoteName = rest.substring(separator + 2);
            if (server.isBlank() || remoteName.isBlank() || remoteName.contains("__")) {
                return null;
            }
            return new ParsedName(server, remoteName);
        }
    }
}
