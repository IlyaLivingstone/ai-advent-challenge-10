package com.ilyalivingstone.aiadvent.day18.scheduler;

import java.util.List;
import java.util.Map;

/**
 * Шлюз планировщика к собственному MCP-серверу.
 *
 * <p>Планировщик не имеет доступа к {@link RunStore} или {@link SchedulerDataService}:
 * он обязан идти через настоящий MCP-клиент. Интерфейс позволяет подменять
 * транспорт в unit-тестах, но в приложении реализация всегда вызывает MCP
 * {@code tools/call}.</p>
 */
public interface SchedulerMcpGateway {

    boolean available();

    List<String> toolNames();

    /** Вызов MCP-инструмента по его имени на сервере (без namespace). */
    Map<String, Object> call(String remoteTool, Map<String, Object> arguments);
}
