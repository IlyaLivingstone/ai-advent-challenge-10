package com.ilyalivingstone.aiadvent.day15;

/**
 * Тип инварианта. Тип определяет детерминированные правила кодового guard-а,
 * которые применяются к финальному ответу модели.
 */
public enum InvariantType {

    ARCHITECTURE("architecture", "Архитектура и технические решения",
            "Запрещены решения, меняющие зафиксированную архитектуру (микросервисы, Kubernetes, брокеры сообщений)."),
    TECH_STACK("tech_stack", "Технологический стек",
            "Запрещена смена языка и backend-фреймворка; стек зафиксирован как Java 21 + Spring Boot."),
    EXTERNAL_API("external_api", "Внешние API",
            "Запрещены внешние API, облачные LLM-сервисы и сторонние платные интеграции."),
    BUSINESS_RULE("business_rule", "Бизнес-правила",
            "Запрещены решения, нарушающие бюджет, срок, название проекта и правило бесплатных библиотек.");

    private final String code;
    private final String label;
    private final String guardDescription;

    InvariantType(String code, String label, String guardDescription) {
        this.code = code;
        this.label = label;
        this.guardDescription = guardDescription;
    }

    @com.fasterxml.jackson.annotation.JsonValue
    public String code() {
        return code;
    }

    public String label() {
        return label;
    }

    public String guardDescription() {
        return guardDescription;
    }

    @com.fasterxml.jackson.annotation.JsonCreator
    public static InvariantType fromCode(String code) {
        if (code != null) {
            String normalized = code.strip().toLowerCase(java.util.Locale.ROOT);
            for (InvariantType type : values()) {
                if (type.code.equals(normalized) || type.name().equalsIgnoreCase(normalized)) {
                    return type;
                }
            }
        }
        throw new IllegalArgumentException("Неизвестный тип инварианта: " + code);
    }
}
