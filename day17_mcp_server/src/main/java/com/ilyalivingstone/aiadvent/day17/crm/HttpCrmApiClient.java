package com.ilyalivingstone.aiadvent.day17.crm;

import com.ilyalivingstone.aiadvent.day17.LocalServer;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.springframework.core.ParameterizedTypeReference;
import org.springframework.stereotype.Component;
import org.springframework.web.client.ResourceAccessException;
import org.springframework.web.client.RestClient;
import org.springframework.web.client.RestClientResponseException;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/**
 * HTTP-клиент mock CRM API на Spring RestClient.
 *
 * <p>Используется MCP-инструментами внутри execute: сначала реальный HTTP
 * запрос к {@code /api/crm/**}, затем результат или ошибка API возвращается
 * в MCP-ответе. Ошибки 4xx/5xx mock API не теряются, а превращаются в
 * {@link CrmApiException} с HTTP-статусом и фактическим текстом.</p>
 */
@Component
public class HttpCrmApiClient implements CrmApiClient {

    private static final ParameterizedTypeReference<List<CrmCustomer>> CUSTOMERS =
            new ParameterizedTypeReference<>() {
            };
    private static final ParameterizedTypeReference<List<CrmTicket>> TICKETS =
            new ParameterizedTypeReference<>() {
            };

    private final CrmProperties properties;
    private final LocalServer localServer;
    private final JsonMapper jsonMapper;

    private volatile RestClient client;
    private volatile String clientBaseUrl;

    public HttpCrmApiClient(CrmProperties properties, LocalServer localServer, JsonMapper jsonMapper) {
        this.properties = properties;
        this.localServer = localServer;
        this.jsonMapper = jsonMapper;
    }

    @Override
    public List<CrmCustomer> listCustomers(String status) {
        return execute("listCustomers", () -> rest().get()
                .uri(uriBuilder -> uriBuilder.path("/api/crm/customers")
                        .queryParamIfPresent("status", java.util.Optional.ofNullable(
                                status == null || status.isBlank() ? null : status))
                        .build())
                .retrieve()
                .body(CUSTOMERS));
    }

    @Override
    public CrmCustomer getCustomer(String customerId) {
        return execute("getCustomer", () -> rest().get()
                .uri("/api/crm/customers/{id}", customerId)
                .retrieve()
                .body(CrmCustomer.class));
    }

    @Override
    public List<CrmTicket> getTickets(String customerId) {
        return execute("getTickets", () -> rest().get()
                .uri("/api/crm/customers/{id}/tickets", customerId)
                .retrieve()
                .body(TICKETS));
    }

    @Override
    public CrmTicket createTicket(String customerId, String subject, String priority) {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("customerId", customerId);
        body.put("subject", subject);
        body.put("priority", priority);
        return execute("createTicket", () -> rest().post()
                .uri("/api/crm/tickets")
                .body(body)
                .retrieve()
                .body(CrmTicket.class));
    }

    @Override
    public Map<String, Object> summary() {
        return execute("summary", () -> rest().get()
                .uri("/api/crm/summary")
                .retrieve()
                .body(new ParameterizedTypeReference<Map<String, Object>>() {
                }));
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
                throw new CrmApiException(502, "EMPTY_RESPONSE",
                        "mock CRM API вернул пустой ответ на " + operation);
            }
            return result;
        } catch (CrmApiException error) {
            throw error;
        } catch (RestClientResponseException error) {
            throw apiError(operation, error);
        } catch (ResourceAccessException error) {
            throw new CrmApiException(0, "CRM_UNAVAILABLE",
                    "mock CRM API недоступен по " + baseUrl() + ": " + error.getMessage());
        }
    }

    private CrmApiException apiError(String operation, RestClientResponseException error) {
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
                // Тело не JSON — оставим фактический текст ниже.
            }
        }
        if (message == null || message.isBlank()) {
            message = body == null || body.isBlank()
                    ? "HTTP " + status + " от mock CRM API"
                    : "HTTP " + status + " от mock CRM API: " + body;
        }
        return new CrmApiException(status, code,
                "Ошибка mock CRM API в " + operation + " (HTTP " + status + "): " + message);
    }

    private static String trimTrailingSlash(String value) {
        String result = value;
        while (result.length() > 1 && result.endsWith("/")) {
            result = result.substring(0, result.length() - 1);
        }
        return result;
    }
}
