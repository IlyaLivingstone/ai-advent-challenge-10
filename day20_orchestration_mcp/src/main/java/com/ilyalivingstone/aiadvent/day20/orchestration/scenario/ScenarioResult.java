package com.ilyalivingstone.aiadvent.day20.orchestration.scenario;

import java.util.List;
import java.util.Map;

/** Итог диагностического сценария (§9.3 DESIGN). */
public record ScenarioResult(String mode,
                             boolean ok,
                             String stopReason,
                             String error,
                             String startedAt,
                             String finishedAt,
                             long durationMs,
                             Map<String, Object> preflight,
                             Map<String, String> servers,
                             List<ScenarioStep> steps,
                             ScenarioReport report) {

    public ScenarioResult {
        steps = steps == null ? List.of() : List.copyOf(steps);
        servers = servers == null
                ? Map.of()
                : java.util.Collections.unmodifiableMap(new java.util.LinkedHashMap<>(servers));
    }
}
