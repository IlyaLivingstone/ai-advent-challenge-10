package com.ilyalivingstone.aiadvent.day15;

import org.springframework.stereotype.Service;

/**
 * Lifecycle памяти: при переходе FSM в {@code done} рабочая память сессии и временные
 * DELETE_ON_DONE-факты очищаются, а REPLACE/APPEND остаются. Очистка журналируется
 * в append-only журнал памяти.
 */
@Service
public class MemoryLifecycleService {

    public static final String DONE_REASON = "завершение задачи (FSM done)";

    private final MemoryStore store;

    public MemoryLifecycleService(MemoryStore store) {
        this.store = store;
    }

    public MemoryStore.CleanupResult onTaskDone(AgentSession session, String reason) {
        if (session == null) {
            throw new IllegalArgumentException("Не указана сессия для очистки памяти");
        }
        MemoryStore.CleanupResult result = store.cleanupOnDone(
                session.working(), session.id(), reason == null ? DONE_REASON : reason
        );
        session.working().clear();
        return result;
    }
}
