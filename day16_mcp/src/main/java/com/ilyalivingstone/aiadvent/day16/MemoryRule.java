package com.ilyalivingstone.aiadvent.day16;

import java.util.List;

/**
 * Типизированное правило долговременной памяти: канонический ключ, правило
 * {@link MemoryPolicy}, подписи и алиасы, по которым извлечённый факт приводится
 * к каноническому ключу кодом (а не на усмотрение модели).
 */
public record MemoryRule(
        String canonicalKey,
        MemoryPolicy policy,
        String title,
        String description,
        List<String> aliases
) {

    public MemoryRule {
        if (canonicalKey == null || canonicalKey.isBlank()) {
            throw new IllegalArgumentException("Канонический ключ правила памяти не может быть пустым");
        }
        canonicalKey = canonicalKey.strip();
        if (policy == null) {
            policy = MemoryPolicy.REPLACE;
        }
        title = title == null ? canonicalKey : title.strip();
        description = description == null ? "" : description.strip();
        aliases = aliases == null ? List.of() : List.copyOf(aliases);
    }
}
