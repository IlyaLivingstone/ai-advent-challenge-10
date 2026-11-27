package com.ilyalivingstone.aiadvent.day20.orchestration.scenario;

import java.util.Map;

/** Один шаг диагностического сценария — та же форма, что запись trace (§7.2 DESIGN). */
public record ScenarioStep(int index,
                           String source,
                           Integer round,
                           String server,
                           String tool,
                           String namespacedName,
                           Map<String, Object> arguments,
                           boolean ok,
                           boolean isError,
                           boolean unavailable,
                           long durationMs,
                           Map<String, Object> result,
                           String error) {

    @SuppressWarnings("unchecked")
    public static ScenarioStep from(Map<String, Object> entry) {
        return new ScenarioStep(
                number(entry.get("index")),
                (String) entry.get("source"),
                entry.get("round") == null ? null : number(entry.get("round")),
                (String) entry.get("server"),
                (String) entry.get("tool"),
                (String) entry.get("namespacedName"),
                (Map<String, Object>) entry.get("arguments"),
                Boolean.TRUE.equals(entry.get("ok")),
                Boolean.TRUE.equals(entry.get("isError")),
                Boolean.TRUE.equals(entry.get("unavailable")),
                number(entry.get("durationMs")),
                (Map<String, Object>) entry.get("result"),
                (String) entry.get("error"));
    }

    private static int number(Object value) {
        return value instanceof Number number ? number.intValue() : 0;
    }
}
