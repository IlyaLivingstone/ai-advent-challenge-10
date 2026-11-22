package com.ilyalivingstone.aiadvent.day15;

import java.time.Instant;

/**
 * Запись append-only журнала изменений инварианта: что и на что заменено,
 * кто и когда это сделал. Пишется только явными API-командами.
 */
public record InvariantChange(
        String changeId,
        Instant at,
        String invariantId,
        InvariantType type,
        String title,
        String action,
        String oldValue,
        String newValue,
        Boolean oldActive,
        Boolean newActive,
        int oldVersion,
        int newVersion,
        String source,
        String note
) {
}
