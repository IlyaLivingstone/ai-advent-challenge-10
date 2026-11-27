package com.ilyalivingstone.aiadvent.day20.orchestration;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.context.event.ContextClosedEvent;
import org.springframework.context.event.EventListener;
import org.springframework.stereotype.Component;

/**
 * Закрывает три MCP-соединения до остановки встроенного веб-сервера.
 *
 * <p>Активные Streamable HTTP/stdio-сессии держат запросы и дочерний npx-процесс.
 * Поэтому {@link OrchestrationManager#closeAll()} вызывается на
 * {@link ContextClosedEvent} — до того, как graceful shutdown Tomcat начнёт
 * ждать освобождения активных запросов. {@code @PreDestroy} остаётся страховкой,
 * а {@code closeAll()} идемпотентен.</p>
 */
@Component
public class OrchestrationShutdownCoordinator {

    private static final Logger log = LoggerFactory.getLogger(OrchestrationShutdownCoordinator.class);

    private final OrchestrationManager manager;

    public OrchestrationShutdownCoordinator(OrchestrationManager manager) {
        this.manager = manager;
    }

    @EventListener(ContextClosedEvent.class)
    public void closeBeforeWebShutdown() {
        try {
            manager.closeAll();
        } catch (RuntimeException error) {
            log.warn("Ошибка закрытия MCP-оркестрации при остановке: {}", error.getMessage());
        }
    }
}
