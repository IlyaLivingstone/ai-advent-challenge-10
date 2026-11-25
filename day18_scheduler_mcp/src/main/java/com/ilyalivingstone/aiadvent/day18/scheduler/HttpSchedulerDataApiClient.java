package com.ilyalivingstone.aiadvent.day18.scheduler;

import com.ilyalivingstone.aiadvent.day18.LocalServer;
import java.time.Instant;
import java.util.Map;
import org.springframework.core.ParameterizedTypeReference;
import org.springframework.stereotype.Component;
import org.springframework.web.client.ResourceAccessException;
import org.springframework.web.client.RestClient;
import org.springframework.web.client.RestClientResponseException;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/**
 * HTTP-реализация клиента mock API. Базовый URL берётся из конфигурации, а по
 * умолчанию — фактический локальный порт этого приложения (в тестах RANDOM_PORT
 * публикует {@code local.server.port}).
 */
@Component
public class HttpSchedulerDataApiClient implements SchedulerDataApiClient {

    private static final ParameterizedTypeReference<Map<String, Object>> MAP =
            new ParameterizedTypeReference<>() {
            };

    private final SchedulerDataProperties properties;
    private final LocalServer localServer;
    private final JsonMapper jsonMapper;

    private volatile RestClient client;
    private volatile String clientBaseUrl;

    public HttpSchedulerDataApiClient(SchedulerDataProperties properties, LocalServer localServer,
                                      JsonMapper jsonMapper) {
        this.properties = properties;
        this.localServer = localServer;
        this.jsonMapper = jsonMapper;
    }

    @Override
    public Map<String, Object> periodic(Instant at, String taskId) {
        return execute("periodic", () -> rest().get()
                .uri(uriBuilder -> uriBuilder.path("/api/scheduler-data/periodic")
                        .queryParamIfPresent("at", java.util.Optional.ofNullable(
                                at == null ? null : at.toString()))
                        .queryParamIfPresent("taskId", java.util.Optional.ofNullable(
                                taskId == null || taskId.isBlank() ? null : taskId))
                        .build())
                .retrieve()
                .body(MAP));
    }

    @Override
    public Map<String, Object> saveRun(RunRecord run) {
        return execute("saveRun", () -> rest().post()
                .uri("/api/scheduler-data/runs")
                .body(run)
                .retrieve()
                .body(MAP));
    }

    @Override
    public Map<String, Object> readRuns(String taskId, String period, Instant from, Instant to,
                                        RunStatus status, Integer limit) {
        return execute("readRuns", () -> rest().get()
                .uri(uriBuilder -> uriBuilder.path("/api/scheduler-data/runs")
                        .queryParamIfPresent("taskId", java.util.Optional.ofNullable(
                                taskId == null || taskId.isBlank() ? null : taskId))
                        .queryParamIfPresent("period", java.util.Optional.ofNullable(
                                period == null || period.isBlank() ? null : period))
                        .queryParamIfPresent("from", java.util.Optional.ofNullable(
                                from == null ? null : from.toString()))
                        .queryParamIfPresent("to", java.util.Optional.ofNullable(
                                to == null ? null : to.toString()))
                        .queryParamIfPresent("status", java.util.Optional.ofNullable(
                                status == null ? null : status.name()))
                        .queryParamIfPresent("limit", java.util.Optional.ofNullable(limit))
                        .build())
                .retrieve()
                .body(MAP));
    }

    @Override
    public Map<String, Object> saveSummary(SummaryRecord summary) {
        return execute("saveSummary", () -> rest().post()
                .uri("/api/scheduler-data/summaries")
                .body(summary)
                .retrieve()
                .body(MAP));
    }

    @Override
    public Map<String, Object> readSummaries(String summaryId, String taskId, Instant from, Instant to,
                                             Integer limit) {
        return execute("readSummaries", () -> rest().get()
                .uri(uriBuilder -> uriBuilder.path("/api/scheduler-data/summaries")
                        .queryParamIfPresent("summaryId", java.util.Optional.ofNullable(
                                summaryId == null || summaryId.isBlank() ? null : summaryId))
                        .queryParamIfPresent("taskId", java.util.Optional.ofNullable(
                                taskId == null || taskId.isBlank() ? null : taskId))
                        .queryParamIfPresent("from", java.util.Optional.ofNullable(
                                from == null ? null : from.toString()))
                        .queryParamIfPresent("to", java.util.Optional.ofNullable(
                                to == null ? null : to.toString()))
                        .queryParamIfPresent("limit", java.util.Optional.ofNullable(limit))
                        .build())
                .retrieve()
                .body(MAP));
    }

    @Override
    public String baseUrl() {
        String configured = properties.getBaseUrl();
        if (configured != null && !configured.isBlank()) {
            return trimTrailingSlash(configured.strip());
        }
        return localServer.baseUrl();
    }

    private RestClient rest() {
        String base = baseUrl();
        RestClient current = client;
        if (current == null || !base.equals(clientBaseUrl)) {
            current = RestClient.builder().baseUrl(base).build();
            client = current;
            clientBaseUrl = base;
        }
        return current;
    }

    private <T> T execute(String operation, java.util.function.Supplier<T> call) {
        try {
            T result = call.get();
            if (result == null) {
                throw new SchedulerDataException(502, "EMPTY_RESPONSE",
                        "mock API данных планировщика вернул пустой ответ на " + operation);
            }
            return result;
        } catch (SchedulerDataException error) {
            throw error;
        } catch (RestClientResponseException error) {
            throw apiError(operation, error);
        } catch (ResourceAccessException error) {
            throw new SchedulerDataException(0, "SCHEDULER_DATA_UNAVAILABLE",
                    "mock API данных планировщика недоступен по " + baseUrl() + ": " + error.getMessage());
        }
    }

    private SchedulerDataException apiError(String operation, RestClientResponseException error) {
        int status = error.getStatusCode().value();
        String body = error.getResponseBodyAsString();
        String message = null;
        String code = "API_ERROR";
        if (body != null && !body.isBlank()) {
            try {
                JsonNode json = jsonMapper.readTree(body);
                if (json.hasNonNull("error")) {
                    message = json.get("error").asString();
                }
                if (json.hasNonNull("code")) {
                    code = json.get("code").asString();
                }
            } catch (RuntimeException ignored) {
                // тело не JSON — покажем фактический текст
            }
        }
        if (message == null || message.isBlank()) {
            message = body == null || body.isBlank()
                    ? "HTTP " + status + " от mock API данных планировщика"
                    : "HTTP " + status + " от mock API данных планировщика: " + body;
        }
        return new SchedulerDataException(status, code,
                "Ошибка mock API данных планировщика в " + operation + " (HTTP " + status + "): " + message);
    }

    private static String trimTrailingSlash(String value) {
        String result = value;
        while (result.length() > 1 && result.endsWith("/")) {
            result = result.substring(0, result.length() - 1);
        }
        return result;
    }
}
