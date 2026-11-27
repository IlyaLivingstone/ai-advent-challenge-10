package com.ilyalivingstone.aiadvent.day20.orchestration.scenario;

/** Попытка запустить второй сценарий одновременно (HTTP 409). */
public class ScenarioConflictException extends RuntimeException {

    public ScenarioConflictException(String message) {
        super(message);
    }
}
