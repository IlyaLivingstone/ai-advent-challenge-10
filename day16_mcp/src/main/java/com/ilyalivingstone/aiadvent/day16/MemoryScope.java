package com.ilyalivingstone.aiadvent.day16;

import com.fasterxml.jackson.annotation.JsonCreator;
import com.fasterxml.jackson.annotation.JsonValue;

/**
 * Слой, к которому относится факт памяти.
 *
 * <p>Долговременные факты хранятся в отдельном версионированном хранилище.
 * Рабочая память остаётся в сессии, но её очистка при {@code done} журналируется
 * с тем же типом scope.</p>
 */
public enum MemoryScope {

    LONG_TERM("LONG_TERM"),
    WORKING("WORKING");

    private final String code;

    MemoryScope(String code) {
        this.code = code;
    }

    @JsonValue
    public String code() {
        return code;
    }

    @JsonCreator
    public static MemoryScope fromCode(String code) {
        if (code != null) {
            String normalized = code.strip().toUpperCase(java.util.Locale.ROOT).replace('-', '_')
                    .replace(' ', '_');
            for (MemoryScope scope : values()) {
                if (scope.code.equals(normalized) || scope.name().equals(normalized)) {
                    return scope;
                }
            }
        }
        throw new IllegalArgumentException(
                "Неизвестный слой памяти: «" + (code == null ? "" : code)
                        + "». Допустимые слои: LONG_TERM, WORKING.");
    }
}
