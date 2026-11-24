package com.ilyalivingstone.aiadvent.day17.mcp.server;

import com.ilyalivingstone.aiadvent.day17.crm.CrmApiClient;
import com.ilyalivingstone.aiadvent.day17.crm.CrmApiException;
import com.ilyalivingstone.aiadvent.day17.crm.CrmCustomer;
import com.ilyalivingstone.aiadvent.day17.crm.CrmNotFoundException;
import com.ilyalivingstone.aiadvent.day17.crm.CrmTicket;
import com.ilyalivingstone.aiadvent.day17.crm.CrmValidationException;
import io.modelcontextprotocol.server.McpServerFeatures;
import io.modelcontextprotocol.spec.McpSchema;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;
import tools.jackson.databind.json.JsonMapper;

/**
 * MCP-инструменты собственного сервера Day 17.
 *
 * <p>Каждый инструмент имеет описание и JSON-схему входных параметров, а
 * внутри execute вызывает REST mock CRM API через {@link CrmApiClient}.
 * Ошибки валидации аргументов и ошибки mock API возвращаются как
 * {@code CallToolResult.isError=true} с фактическим текстом, поэтому модель
 * видит реальную причину, а не выдуманный результат.</p>
 */
@Component
public class CrmMcpTools {

    private static final Logger log = LoggerFactory.getLogger(CrmMcpTools.class);

    private final CrmApiClient crm;
    private final JsonMapper jsonMapper;
    private final McpServerTelemetry telemetry;
    private final List<McpServerFeatures.SyncToolSpecification> specifications;

    public CrmMcpTools(CrmApiClient crm, JsonMapper jsonMapper, McpServerTelemetry telemetry) {
        this.crm = crm;
        this.jsonMapper = jsonMapper;
        this.telemetry = telemetry;
        this.specifications = List.of(
                getCustomer(), listCustomers(), getCustomerTickets(), createTicket(), crmSummary());
    }

    public List<McpServerFeatures.SyncToolSpecification> specifications() {
        return specifications;
    }

    public List<McpSchema.Tool> definitions() {
        return specifications.stream().map(McpServerFeatures.SyncToolSpecification::tool).toList();
    }

    private McpServerFeatures.SyncToolSpecification getCustomer() {
        Map<String, Object> schema = schema(Map.of(
                "customerId", property("string", "Идентификатор клиента mock CRM, например C-1001")
        ), List.of("customerId"));
        return tool("get_customer", "get_customer",
                "Возвращает клиента мини-CRM по идентификатору: компанию, контакт, тариф, статус "
                        + "и число открытых тикетов. Данные читаются из REST mock API. "
                        + "Неизвестный идентификатор возвращает isError=true с текстом ошибки API.",
                schema, arguments -> {
                    String customerId = requireString(arguments, "customerId");
                    CrmCustomer customer = crm.getCustomer(customerId);
                    Map<String, Object> view = new LinkedHashMap<>();
                    view.put("customer", customer);
                    return view;
                });
    }

    private McpServerFeatures.SyncToolSpecification listCustomers() {
        Map<String, Object> schema = schema(Map.of(
                "status", enumProperty(List.of("active", "trial", "paused", "churned"),
                        "Необязательный фильтр по статусу клиента")
        ), List.of());
        return tool("list_customers", "list_customers",
                "Возвращает список клиентов мини-CRM с необязательным фильтром по статусу "
                        + "(active, trial, paused, churned). Данные читаются из REST mock API.",
                schema, arguments -> {
                    String status = optionalString(arguments, "status");
                    List<CrmCustomer> customers = crm.listCustomers(status);
                    Map<String, Object> view = new LinkedHashMap<>();
                    view.put("count", customers.size());
                    view.put("status", status == null || status.isBlank() ? "all" : status);
                    view.put("customers", customers);
                    return view;
                });
    }

    private McpServerFeatures.SyncToolSpecification getCustomerTickets() {
        Map<String, Object> schema = schema(Map.of(
                "customerId", property("string", "Идентификатор клиента mock CRM, например C-1001")
        ), List.of("customerId"));
        return tool("get_customer_tickets", "get_customer_tickets",
                "Возвращает тикеты клиента мини-CRM в детерминированном порядке: id, тема, статус, "
                        + "приоритет и дата создания. Данные читаются из REST mock API. "
                        + "Неизвестный клиент возвращает isError=true.",
                schema, arguments -> {
                    String customerId = requireString(arguments, "customerId");
                    List<CrmTicket> tickets = crm.getTickets(customerId);
                    Map<String, Object> view = new LinkedHashMap<>();
                    view.put("customerId", customerId);
                    view.put("count", tickets.size());
                    view.put("tickets", tickets);
                    return view;
                });
    }

    private McpServerFeatures.SyncToolSpecification createTicket() {
        Map<String, Object> properties = new LinkedHashMap<>();
        properties.put("customerId", property("string", "Идентификатор клиента mock CRM, например C-1001"));
        properties.put("subject", property("string", "Тема тикета, 3–200 символов"));
        properties.put("priority", enumProperty(List.of("low", "normal", "high"),
                "Приоритет тикета, по умолчанию normal"));
        Map<String, Object> schema = schema(properties, List.of("customerId", "subject"));
        return tool("create_ticket", "create_ticket",
                "Создаёт тикет в mock CRM API для существующего клиента и возвращает созданный тикет. "
                        + "Обязательны customerId и subject; priority — low/normal/high. "
                        + "Неизвестный клиент или некорректные данные возвращают isError=true с текстом API.",
                schema, arguments -> {
                    String customerId = requireString(arguments, "customerId");
                    String subject = requireString(arguments, "subject");
                    String priority = optionalString(arguments, "priority");
                    CrmTicket ticket = crm.createTicket(customerId, subject, priority);
                    Map<String, Object> view = new LinkedHashMap<>();
                    view.put("ticket", ticket);
                    return view;
                });
    }

    private McpServerFeatures.SyncToolSpecification crmSummary() {
        return tool("crm_summary", "crm_summary",
                "Возвращает сводку mock CRM API: число клиентов и тикетов по статусам. "
                        + "Параметров нет; данные читаются из REST mock API /api/crm/summary.",
                schema(Map.of(), List.of()), arguments -> {
                    Map<String, Object> summary = crm.summary();
                    Map<String, Object> view = new LinkedHashMap<>();
                    view.put("summary", summary);
                    return view;
                });
    }

    private McpServerFeatures.SyncToolSpecification tool(
            String name, String title, String description, Map<String, Object> inputSchema,
            java.util.function.Function<Map<String, Object>, Object> action) {
        McpSchema.Tool definition = McpSchema.Tool.builder()
                .name(name)
                .title(title)
                .description(description)
                .inputSchema(inputSchema)
                .build();
        return McpServerFeatures.SyncToolSpecification.builder()
                .tool(definition)
                .callHandler((exchange, request) -> invoke(name, request.arguments(), action))
                .build();
    }

    private McpSchema.CallToolResult invoke(String tool, Map<String, Object> arguments,
                                            java.util.function.Function<Map<String, Object>, Object> action) {
        Map<String, Object> args = arguments == null ? Map.of() : arguments;
        long started = System.nanoTime();
        try {
            Object result = action.apply(args);
            String text = writeJson(result);
            long durationMs = elapsedMillis(started);
            telemetry.record(tool, args, false, null, durationMs, text);
            log.info("MCP tool call tool={} ok=true durationMs={} args={}", tool, durationMs,
                    com.ilyalivingstone.aiadvent.day17.SecretRedactor.redact(args));
            return McpSchema.CallToolResult.builder()
                    .structuredContent(result)
                    .addTextContent(text)
                    .isError(false)
                    .build();
        } catch (CrmApiException error) {
            return failure(tool, args, started, error.code(), error.getMessage());
        } catch (CrmNotFoundException error) {
            return failure(tool, args, started, "CUSTOMER_NOT_FOUND", error.getMessage());
        } catch (CrmValidationException error) {
            return failure(tool, args, started, "INVALID_ARGUMENT", error.getMessage());
        } catch (IllegalArgumentException error) {
            return failure(tool, args, started, "INVALID_ARGUMENTS", error.getMessage());
        } catch (RuntimeException error) {
            return failure(tool, args, started, "TOOL_ERROR",
                    error.getClass().getSimpleName() + ": " + error.getMessage());
        }
    }

    private McpSchema.CallToolResult failure(String tool, Map<String, Object> args, long started,
                                             String code, String message) {
        String text = message == null || message.isBlank() ? "MCP tool " + tool + " завершился ошибкой" : message;
        long durationMs = elapsedMillis(started);
        telemetry.record(tool, args, true, text, durationMs, null);
        log.warn("MCP tool call tool={} ok=false code={} durationMs={} error={}", tool, code, durationMs, text);
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("error", text);
        body.put("code", code);
        return McpSchema.CallToolResult.builder()
                .structuredContent(body)
                .addTextContent(text)
                .isError(true)
                .build();
    }

    private String writeJson(Object value) {
        try {
            return jsonMapper.writeValueAsString(value);
        } catch (RuntimeException error) {
            return String.valueOf(value);
        }
    }

    private static long elapsedMillis(long startedNanos) {
        return Math.max(0, (System.nanoTime() - startedNanos) / 1_000_000L);
    }

    private static String requireString(Map<String, Object> arguments, String name) {
        String value = optionalString(arguments, name);
        if (value == null || value.isBlank()) {
            throw new IllegalArgumentException("Отсутствует обязательный параметр " + name + " (string)");
        }
        return value;
    }

    private static String optionalString(Map<String, Object> arguments, String name) {
        Object value = arguments == null ? null : arguments.get(name);
        if (value == null) {
            return null;
        }
        String text = String.valueOf(value).strip();
        return text.isEmpty() ? null : text;
    }

    private static Map<String, Object> schema(Map<String, Object> properties, List<String> required) {
        Map<String, Object> schema = new LinkedHashMap<>();
        schema.put("type", "object");
        schema.put("properties", properties);
        schema.put("required", required);
        return schema;
    }

    private static Map<String, Object> property(String type, String description) {
        Map<String, Object> property = new LinkedHashMap<>();
        property.put("type", type);
        property.put("description", description);
        return property;
    }

    private static Map<String, Object> enumProperty(List<String> values, String description) {
        Map<String, Object> property = property("string", description);
        property.put("enum", values);
        return property;
    }
}
