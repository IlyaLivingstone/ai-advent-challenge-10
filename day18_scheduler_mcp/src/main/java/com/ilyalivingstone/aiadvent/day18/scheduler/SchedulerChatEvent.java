package com.ilyalivingstone.aiadvent.day18.scheduler;

import java.time.Instant;

/** Одно событие фонового запуска для живой ленты основного чата. */
public record SchedulerChatEvent(
        long id,
        Instant at,
        String type,
        String taskId,
        String runId,
        Integer round,
        Object payload
) {
}
