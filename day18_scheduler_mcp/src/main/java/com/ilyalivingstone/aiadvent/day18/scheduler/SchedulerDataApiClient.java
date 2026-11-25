package com.ilyalivingstone.aiadvent.day18.scheduler;

import java.time.Instant;
import java.util.Map;

/**
 * HTTP-клиент mock API данных планировщика.
 *
 * <p>MCP-инструменты используют эту абстракцию и ходят по HTTP. Прямой вызов
 * {@link SchedulerDataService} из MCP-сервера запрещён — иначе протокол MCP
 * проверялся бы только формально.</p>
 */
public interface SchedulerDataApiClient {

    Map<String, Object> periodic(Instant at, String taskId);

    Map<String, Object> saveRun(RunRecord run);

    Map<String, Object> readRuns(String taskId, String period, Instant from, Instant to,
                                 RunStatus status, Integer limit);

    Map<String, Object> saveSummary(SummaryRecord summary);

    Map<String, Object> readSummaries(String summaryId, String taskId, Instant from, Instant to, Integer limit);

    String baseUrl();
}
