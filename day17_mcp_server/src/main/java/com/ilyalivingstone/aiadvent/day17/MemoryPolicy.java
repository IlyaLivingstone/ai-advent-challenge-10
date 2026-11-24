package com.ilyalivingstone.aiadvent.day17;

import com.fasterxml.jackson.annotation.JsonCreator;
import com.fasterxml.jackson.annotation.JsonValue;

/**
 * Типизированное правило долговременной памяти.
 *
 * <ul>
 *   <li>{@link #REPLACE} — у ключа всегда одно актуальное значение (срок, статус, версия,
 *       выбранный подход, изменяемые требования). Новое значение заменяет старое,
 *       а не добавляется рядом.</li>
 *   <li>{@link #APPEND} — значения накапливаются (принятые решения, история изменений)
 *       без дублей.</li>
 *   <li>{@link #DELETE_ON_DONE} — временный факт живёт до завершения задачи и удаляется
 *       при переходе FSM в {@code done}.</li>
 * </ul>
 */
public enum MemoryPolicy {

    REPLACE("REPLACE"),
    APPEND("APPEND"),
    DELETE_ON_DONE("DELETE_ON_DONE");

    private final String code;

    MemoryPolicy(String code) {
        this.code = code;
    }

    @JsonValue
    public String code() {
        return code;
    }

    @JsonCreator
    public static MemoryPolicy fromCode(String code) {
        if (code != null) {
            String normalized = code.strip().toUpperCase(java.util.Locale.ROOT).replace('-', '_')
                    .replace(' ', '_');
            for (MemoryPolicy policy : values()) {
                if (policy.code.equals(normalized) || policy.name().equals(normalized)) {
                    return policy;
                }
            }
        }
        throw new IllegalArgumentException(
                "Неизвестное правило памяти: «" + (code == null ? "" : code)
                        + "». Допустимые правила: REPLACE, APPEND, DELETE_ON_DONE.");
    }
}
