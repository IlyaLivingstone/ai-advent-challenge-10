package com.ilyalivingstone.aiadvent.day18.scheduler;

import java.time.Instant;
import java.util.Map;

/**
 * Один вызов инструмента во время автономного запуска.
 *
 * <p>Трасса сохраняется вместе с результатом запуска, поэтому видно, какие
 * MCP-инструменты выбрала модель, с какими аргументами и что они вернули.</p>
 */
public record ToolTraceEntry(
        Instant at,
        String tool,
        String remoteName,
        String source,
        Map<String, Object> arguments,
        boolean ok,
        String error,
        String resultPreview,
        long durationMs
) {
    public ToolTraceEntry {
        at = at == null ? Instant.now() : at;
        tool = tool == null ? "" : tool;
        source = source == null || source.isBlank() ? "mcp" : source;
        arguments = arguments == null ? Map.of() : Map.copyOf(arguments);
        error = error == null ? "" : error;
        resultPreview = resultPreview == null ? "" : resultPreview;
    }
}
