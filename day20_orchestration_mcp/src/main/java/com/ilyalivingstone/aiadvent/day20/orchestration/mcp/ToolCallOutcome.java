package com.ilyalivingstone.aiadvent.day20.orchestration.mcp;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Фактический результат вызова MCP-инструмента.
 *
 * <p>Недоступность сервера — это не исключение, а результат
 * ({@code isError=true, unavailable=true, error=...}), который получает
 * модель/сценарий. Данные никогда не выдумываются.</p>
 */
public record ToolCallOutcome(
        boolean ok,
        boolean isError,
        boolean unavailable,
        String server,
        String tool,
        String namespacedName,
        Map<String, Object> arguments,
        String text,
        List<Map<String, Object>> content,
        Map<String, Object> structuredContent,
        String error,
        long durationMs) {

    public ToolCallOutcome {
        arguments = arguments == null
                ? Map.of()
                : java.util.Collections.unmodifiableMap(new LinkedHashMap<>(arguments));
        content = content == null ? List.of() : List.copyOf(content);
    }

    /** JSON, который модель видит в {@code role=tool}. */
    public Map<String, Object> toolMessage() {
        Map<String, Object> message = new LinkedHashMap<>();
        message.put("ok", ok);
        message.put("isError", isError);
        message.put("unavailable", unavailable);
        message.put("server", server);
        message.put("tool", tool);
        message.put("namespacedName", namespacedName);
        message.put("result", isError ? null : text);
        message.put("structuredContent", isError ? null : structuredContent);
        message.put("content", content);
        message.put("error", error);
        return message;
    }

    /** Единая запись trace для scenario и agent. */
    public Map<String, Object> traceEntry(int index, String source, Integer round) {
        Map<String, Object> entry = new LinkedHashMap<>();
        entry.put("index", index);
        entry.put("source", source);
        entry.put("round", round);
        entry.put("server", server);
        entry.put("tool", tool);
        entry.put("namespacedName", namespacedName);
        entry.put("arguments", arguments);
        entry.put("ok", ok);
        entry.put("isError", isError);
        entry.put("unavailable", unavailable);
        entry.put("durationMs", durationMs);
        if (isError) {
            entry.put("result", null);
        } else {
            Map<String, Object> result = new LinkedHashMap<>();
            result.put("text", text);
            result.put("structuredContent", structuredContent);
            entry.put("result", result);
        }
        entry.put("error", error);
        return entry;
    }

    /** Текстовые части результата как список content для toolMessage. */
    public static List<Map<String, Object>> contentView(List<McpSession.McpContentPart> parts) {
        List<Map<String, Object>> content = new ArrayList<>();
        for (McpSession.McpContentPart part : parts) {
            Map<String, Object> view = new LinkedHashMap<>();
            view.put("type", part.type());
            if (part.text() != null) {
                view.put("text", part.text());
            }
            if (part.data() != null && !part.data().isEmpty()) {
                view.put("data", part.data());
            }
            content.add(view);
        }
        return content;
    }
}
