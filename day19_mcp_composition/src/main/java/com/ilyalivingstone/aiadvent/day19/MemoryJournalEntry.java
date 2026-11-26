package com.ilyalivingstone.aiadvent.day19;

import java.time.Instant;

/**
 * Запись append-only журнала памяти. Каждая операция замены, добавления и удаления
 * фиксирует {@code oldValue → newValue}, timestamp, причину, источник, правило и слой.
 */
public record MemoryJournalEntry(
        String entryId,
        Instant timestamp,
        String operation,
        String factId,
        String canonicalKey,
        MemoryPolicy policy,
        MemoryScope scope,
        String oldValue,
        String newValue,
        String reason,
        String source,
        String sessionId
) {

    public MemoryJournalEntry {
        if (entryId == null || entryId.isBlank()) {
            throw new IllegalArgumentException("id записи журнала не может быть пустым");
        }
        if (timestamp == null) {
            timestamp = Instant.now();
        }
        if (operation == null || operation.isBlank()) {
            throw new IllegalArgumentException("Операция журнала памяти не может быть пустой");
        }
        entryId = entryId.strip();
        operation = operation.strip().toUpperCase(java.util.Locale.ROOT);
        if (source == null || source.isBlank()) {
            source = "API";
        } else {
            source = source.strip();
        }
        reason = reason == null ? "" : reason.strip();
    }
}
