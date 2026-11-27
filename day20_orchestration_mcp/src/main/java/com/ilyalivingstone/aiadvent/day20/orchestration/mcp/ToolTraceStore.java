package com.ilyalivingstone.aiadvent.day20.orchestration.mcp;

import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Deque;
import java.util.List;
import java.util.Map;
import org.springframework.stereotype.Component;

/**
 * Ограниченный потокобезопасный буфер trace вызовов MCP-инструментов.
 *
 * <p>{@code index} назначает вызывающая сторона: он уникален и возрастает в
 * пределах одного запуска сценария/запроса агента. Хранятся последние
 * {@value #MAX_ENTRIES} записей, статус отдаёт последние 50.</p>
 */
@Component("orchestrationToolTraceStore")
public class ToolTraceStore {

    public static final int MAX_ENTRIES = 200;

    private final Deque<Map<String, Object>> entries = new ArrayDeque<>();

    /** Записывает результат вызова и возвращает готовую запись trace. */
    public Map<String, Object> record(ToolCallOutcome outcome, String source, Integer round,
                                      int index) {
        Map<String, Object> entry = outcome.traceEntry(index, source, round);
        synchronized (entries) {
            entries.addLast(entry);
            while (entries.size() > MAX_ENTRIES) {
                entries.removeFirst();
            }
        }
        return entry;
    }

    /** Последние {@code limit} записей в порядке возрастания индекса. */
    public List<Map<String, Object>> latest(int limit) {
        int effective = limit <= 0 ? 0 : limit;
        synchronized (entries) {
            int size = entries.size();
            int skip = Math.max(0, size - effective);
            List<Map<String, Object>> tail = new ArrayList<>(entries);
            return List.copyOf(tail.subList(skip, size));
        }
    }

    public int size() {
        synchronized (entries) {
            return entries.size();
        }
    }

    public void clear() {
        synchronized (entries) {
            entries.clear();
        }
    }
}
