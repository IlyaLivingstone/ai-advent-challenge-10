package com.ilyalivingstone.aiadvent.day18.scheduler;

import java.time.Instant;
import java.util.Map;

/** Снимок mock-датчика, который MCP-инструмент get_periodic_data отдаёт модели. */
public record PeriodicDataPoint(
        String source,
        String taskId,
        Instant observedAt,
        long sequence,
        double temperatureC,
        int humidityPct,
        int pressureHpa,
        int co2Ppm,
        double windKph,
        int batteryPct,
        String state,
        boolean anomaly,
        String note,
        Map<String, Object> thresholds
) {
    public PeriodicDataPoint {
        thresholds = thresholds == null ? Map.of() : Map.copyOf(thresholds);
    }
}
