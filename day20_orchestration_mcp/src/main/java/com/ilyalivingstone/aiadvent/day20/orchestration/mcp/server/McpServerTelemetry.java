package com.ilyalivingstone.aiadvent.day20.orchestration.mcp.server;

import com.ilyalivingstone.aiadvent.day20.SecretRedactor;
import java.time.Instant;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Deque;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ConcurrentMap;
import java.util.concurrent.atomic.AtomicLong;

/**
 * Счётчики вызовов MCP-инструментов конкретного сервера (projects или crm).
 *
 * <p>Аргументы и превью результата маскируются {@link SecretRedactor} до
 * сохранения; журнал ограничен последними {@value #MAX_RECENT} вызовами.</p>
 */
public class McpServerTelemetry {

    public static final int MAX_RECENT = 50;

    private final AtomicLong totalCalls = new AtomicLong();
    private final AtomicLong totalErrors = new AtomicLong();
    private final ConcurrentMap<String, AtomicLong> callsByTool = new ConcurrentHashMap<>();
    private final Deque<Map<String, Object>> recent = new ArrayDeque<>();
    private volatile Instant lastCallAt;
    private volatile Instant lastErrorAt;
    private volatile String lastError;

    public void record(String tool, Map<String, Object> arguments, boolean error,
                       String errorMessage, long durationMs, String resultText) {
        totalCalls.incrementAndGet();
        callsByTool.computeIfAbsent(tool, key -> new AtomicLong()).incrementAndGet();
        Instant now = Instant.now();
        lastCallAt = now;
        if (error) {
            totalErrors.incrementAndGet();
            lastErrorAt = now;
            lastError = SecretRedactor.redactText(errorMessage);
        }
        Map<String, Object> entry = new LinkedHashMap<>();
        entry.put("at", now.toString());
        entry.put("tool", tool);
        entry.put("ok", !error);
        entry.put("durationMs", durationMs);
        entry.put("arguments", SecretRedactor.redact(arguments == null ? Map.of() : arguments));
        if (error) {
            entry.put("error", SecretRedactor.redactText(errorMessage));
        } else {
            String safe = SecretRedactor.redactText(resultText == null ? "" : resultText);
            entry.put("resultPreview", safe.length() > 240 ? safe.substring(0, 240) + "…" : safe);
        }
        synchronized (recent) {
            recent.addFirst(entry);
            while (recent.size() > MAX_RECENT) {
                recent.removeLast();
            }
        }
    }

    public Map<String, Object> snapshot() {
        Map<String, Object> view = new LinkedHashMap<>();
        view.put("calls", totalCalls.get());
        view.put("errors", totalErrors.get());
        view.put("lastCallAt", lastCallAt == null ? null : lastCallAt.toString());
        view.put("lastErrorAt", lastErrorAt == null ? null : lastErrorAt.toString());
        view.put("lastError", lastError);
        Map<String, Long> calls = new LinkedHashMap<>();
        callsByTool.forEach((tool, count) -> calls.put(tool, count.get()));
        view.put("callsByTool", calls);
        synchronized (recent) {
            view.put("recent", new ArrayList<>(recent));
        }
        return view;
    }
}
