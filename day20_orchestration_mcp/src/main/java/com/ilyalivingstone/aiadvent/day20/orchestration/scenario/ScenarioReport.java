package com.ilyalivingstone.aiadvent.day20.orchestration.scenario;

/** Фактическое состояние файла отчёта после сценария. */
public record ScenarioReport(String path, boolean exists, long size, String sha256,
                             boolean verified, String content) {
}
