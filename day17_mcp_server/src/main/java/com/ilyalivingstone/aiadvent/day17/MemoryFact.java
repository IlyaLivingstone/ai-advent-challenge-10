package com.ilyalivingstone.aiadvent.day17;

import java.time.Instant;
import java.util.Objects;

/**
 * Версионированная запись долговременной памяти.
 *
 * <p>У каждой записи есть собственный timestamp ({@code createdAt}/{@code updatedAt}),
 * правило {@link MemoryPolicy}, слой {@link MemoryScope}, источник и признак активности.
 * Неактивные записи остаются в файле как история, но никогда не попадают в активный
 * prompt-блок.</p>
 */
public record MemoryFact(
        String id,
        String canonicalKey,
        String value,
        MemoryPolicy policy,
        MemoryScope scope,
        String source,
        boolean active,
        Instant createdAt,
        Instant updatedAt
) {

    public MemoryFact {
        if (id == null || id.isBlank()) {
            throw new IllegalArgumentException("id факта памяти не может быть пустым");
        }
        if (canonicalKey == null || canonicalKey.isBlank()) {
            throw new IllegalArgumentException("canonicalKey факта памяти не может быть пустым");
        }
        if (value == null) {
            value = "";
        }
        id = id.strip();
        canonicalKey = canonicalKey.strip();
        value = value.strip();
        if (policy == null) {
            policy = MemoryPolicy.REPLACE;
        }
        if (scope == null) {
            scope = MemoryScope.LONG_TERM;
        }
        if (source == null || source.isBlank()) {
            source = "API";
        } else {
            source = source.strip();
        }
        if (createdAt == null) {
            createdAt = Instant.now();
        }
        if (updatedAt == null) {
            updatedAt = createdAt;
        }
    }

    public MemoryFact withActive(boolean newActive) {
        return new MemoryFact(id, canonicalKey, value, policy, scope, source, newActive,
                createdAt, updatedAt);
    }

    public boolean sameValue(String other) {
        return other != null && normalizedValue().equals(normalize(other));
    }

    public String normalizedValue() {
        return normalize(value);
    }

    static String normalize(String text) {
        if (text == null) {
            return "";
        }
        return text.strip().replaceAll("\\s+", " ").toLowerCase(java.util.Locale.ROOT);
    }

    @Override
    public boolean equals(Object other) {
        if (this == other) {
            return true;
        }
        if (!(other instanceof MemoryFact fact)) {
            return false;
        }
        return active == fact.active
                && Objects.equals(id, fact.id)
                && Objects.equals(canonicalKey, fact.canonicalKey)
                && Objects.equals(value, fact.value)
                && policy == fact.policy
                && scope == fact.scope
                && Objects.equals(source, fact.source)
                && Objects.equals(createdAt, fact.createdAt)
                && Objects.equals(updatedAt, fact.updatedAt);
    }

    @Override
    public int hashCode() {
        return Objects.hash(id, canonicalKey, value, policy, scope, source, active, createdAt, updatedAt);
    }
}
