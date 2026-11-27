package com.ilyalivingstone.aiadvent.day20.orchestration.scenario;

/** Режим диагностического сценария. */
public enum ScenarioMode {

    NORMAL("normal"),
    FAILURE("failure");

    private final String value;

    ScenarioMode(String value) {
        this.value = value;
    }

    public String value() {
        return value;
    }

    /** Регистрозависимый разбор: нормативный контракт (normal|failure). */
    public static ScenarioMode parse(String mode) {
        if (mode == null) {
            throw new IllegalArgumentException("Неизвестный mode: null (normal|failure)");
        }
        return switch (mode) {
            case "normal" -> NORMAL;
            case "failure" -> FAILURE;
            default -> throw new IllegalArgumentException(
                    "Неизвестный mode: " + mode + " (normal|failure)");
        };
    }
}
