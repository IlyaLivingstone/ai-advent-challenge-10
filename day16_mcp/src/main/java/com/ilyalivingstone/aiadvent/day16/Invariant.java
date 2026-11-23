package com.ilyalivingstone.aiadvent.day16;

import java.time.Instant;

/**
 * Инвариант проекта. Хранится отдельно от сообщений диалога, памяти и профиля.
 *
 * <p>{@code version} увеличивается только явной API-командой изменения; это позволяет
 * обнаруживать конфликт конкурентного изменения. {@code source} фиксирует, откуда
 * пришло текущее значение: SEED, API, UI, RESET.</p>
 */
public record Invariant(
        String id,
        InvariantType type,
        String title,
        String value,
        boolean active,
        int version,
        Instant createdAt,
        Instant updatedAt,
        String source
) {

    public Invariant {
        if (id == null || id.isBlank()) {
            throw new IllegalArgumentException("Пустой id инварианта");
        }
        if (type == null) {
            throw new IllegalArgumentException("Не указан тип инварианта " + id);
        }
        if (title == null || title.isBlank()) {
            throw new IllegalArgumentException("Пустой заголовок инварианта " + id);
        }
        if (value == null || value.isBlank()) {
            throw new IllegalArgumentException("Пустое значение инварианта " + id);
        }
        id = id.strip();
        title = title.strip();
        value = value.strip();
        source = source == null || source.isBlank() ? "SEED" : source.strip();
        createdAt = createdAt == null ? Instant.now() : createdAt;
        updatedAt = updatedAt == null ? createdAt : updatedAt;
    }

    public Invariant withValueAndActivity(String newValue, boolean newActive, String newSource, Instant at) {
        return new Invariant(id, type, title, newValue, newActive, version + 1,
                createdAt, at == null ? Instant.now() : at, newSource);
    }
}
