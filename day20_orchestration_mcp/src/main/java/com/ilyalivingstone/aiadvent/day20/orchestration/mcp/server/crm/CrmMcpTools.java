package com.ilyalivingstone.aiadvent.day20.orchestration.mcp.server.crm;

import com.ilyalivingstone.aiadvent.day20.SecretRedactor;
import com.ilyalivingstone.aiadvent.day20.orchestration.domain.CrmCustomer;
import com.ilyalivingstone.aiadvent.day20.orchestration.domain.CrmNotFoundException;
import com.ilyalivingstone.aiadvent.day20.orchestration.domain.CrmService;
import com.ilyalivingstone.aiadvent.day20.orchestration.domain.CrmTicket;
import com.ilyalivingstone.aiadvent.day20.orchestration.domain.CrmValidationException;
import com.ilyalivingstone.aiadvent.day20.orchestration.mcp.server.McpServerTelemetry;
import io.modelcontextprotocol.server.McpServerFeatures;
import io.modelcontextprotocol.spec.McpSchema;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;
import tools.jackson.databind.json.JsonMapper;

/**
 * MCP-инструменты собственного сервера crm: {@code search}, {@code get_customer},
 * {@code get_customer_tickets}, {@code create_ticket}.
 *
 * <p>Имя {@code search} намеренно совпадает с projects-MCP: конфликт разрешается
 * namespace'ом {@code mcp__crm__search}, а не переименованием.</p>
 */
@Component
public class CrmMcpTools {

    private static final Logger log = LoggerFactory.getLogger(CrmMcpTools.class);

    private final CrmService crm;
    private final JsonMapper jsonMapper;
    private final McpServerTelemetry telemetry = new McpServerTelemetry();
    private final List<McpServerFeatures.SyncToolSpecification> specifications;

    public CrmMcpTools(CrmService crm, JsonMapper jsonMapper) {
        this.crm = crm;
        this.jsonMapper = jsonMapper;
        this.specifications = List.of(searchTool(), getCustomerTool(), getCustomerTicketsTool(),
                createTicketTool());
    }

    public List<McpServerFeatures.SyncToolSpecification> specifications() {
        return specifications;
    }

    public List<McpSchema.Tool> definitions() {
        return specifications.stream().map(McpServerFeatures.SyncToolSpecification::tool).toList();
    }

    public McpServerTelemetry telemetry() {
        return telemetry;
    }

    private McpServerFeatures.SyncToolSpecification searchTool() {
        Map<String, Object> properties = new LinkedHashMap<>();
        properties.put("query", property("string",
                "Поисковый запрос по id/name/contact/email клиентов (минимум 1 символ)"));
        Map<String, Object> limit = property("integer",
                "Максимальное количество результатов (1..20, по умолчанию 5)");
        limit.put("minimum", 1);
        limit.put("maximum", 20);
        limit.put("default", 5);
        properties.put("limit", limit);
        return tool("search", "search",
                "Ищет клиентов mock CRM по id/name/contact/email без учёта регистра. "
                        + "Возвращает {query, count, customers[]}; пустой результат — валидный ответ "
                        + "с count=0. Клиент связан с проектом через customerId.",
                schema(properties, List.of("query")),
                arguments -> {
                    List<CrmCustomer> found = crm.search(optionalString(arguments, "query"),
                            optionalInt(arguments, "limit"));
                    Map<String, Object> result = new LinkedHashMap<>();
                    result.put("query", optionalString(arguments, "query"));
                    result.put("count", found.size());
                    result.put("customers", found.stream().map(CrmMcpTools::customerView).toList());
                    return result;
                });
    }

    private McpServerFeatures.SyncToolSpecification getCustomerTool() {
        Map<String, Object> properties = new LinkedHashMap<>();
        properties.put("customerId", property("string",
                "Идентификатор клиента из customerId проекта или search, например C-2001"));
        return tool("get_customer", "get_customer",
                "Возвращает клиента mock CRM: {customer:{id,name,contact,email,plan,status,since,"
                        + "openTickets}}. Неизвестный id — isError=true.",
                schema(properties, List.of("customerId")),
                arguments -> {
                    CrmCustomer customer = crm.get(requireString(arguments, "customerId"));
                    Map<String, Object> result = new LinkedHashMap<>();
                    result.put("customer", customerView(customer));
                    return result;
                });
    }

    private McpServerFeatures.SyncToolSpecification getCustomerTicketsTool() {
        Map<String, Object> properties = new LinkedHashMap<>();
        properties.put("customerId", property("string", "Идентификатор клиента, например C-2001"));
        return tool("get_customer_tickets", "get_customer_tickets",
                "Возвращает тикеты клиента: {customerId, count, tickets[]} в детерминированном "
                        + "порядке. Неизвестный id — isError=true.",
                schema(properties, List.of("customerId")),
                arguments -> {
                    String customerId = requireString(arguments, "customerId");
                    List<CrmTicket> tickets = crm.tickets(customerId);
                    Map<String, Object> result = new LinkedHashMap<>();
                    result.put("customerId", customerId);
                    result.put("count", tickets.size());
                    result.put("tickets", tickets.stream().map(CrmMcpTools::ticketView).toList());
                    return result;
                });
    }

    private McpServerFeatures.SyncToolSpecification createTicketTool() {
        Map<String, Object> properties = new LinkedHashMap<>();
        properties.put("customerId", property("string", "Идентификатор существующего клиента"));
        Map<String, Object> subject = property("string",
                "Тема тикета, от 3 до 200 символов");
        subject.put("minLength", 3);
        subject.put("maxLength", 200);
        properties.put("subject", subject);
        properties.put("priority", enumProperty(List.of("low", "normal", "high"),
                "Приоритет тикета, по умолчанию normal"));
        return tool("create_ticket", "create_ticket",
                "Создаёт тикет клиента: {ticket:{id,customerId,subject,status,priority,createdAt}}. "
                        + "Время детерминированное, без now(). Валидация subject/priority и "
                        + "неизвестный клиент — isError=true.",
                schema(properties, List.of("customerId", "subject")),
                arguments -> {
                    CrmTicket ticket = crm.createTicket(
                            requireString(arguments, "customerId"),
                            optionalString(arguments, "subject"),
                            optionalString(arguments, "priority"));
                    Map<String, Object> result = new LinkedHashMap<>();
                    result.put("ticket", ticketView(ticket));
                    return result;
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
            log.info("crm MCP tool={} ok=true durationMs={} args={}", tool, durationMs,
                    SecretRedactor.redact(args));
            return McpSchema.CallToolResult.builder()
                    .structuredContent(result)
                    .addTextContent(text)
                    .isError(false)
                    .build();
        } catch (CrmNotFoundException error) {
            return failure(tool, args, started, "NOT_FOUND", error.getMessage());
        } catch (CrmValidationException | IllegalArgumentException error) {
            return failure(tool, args, started, "INVALID_ARGUMENTS", error.getMessage());
        } catch (RuntimeException error) {
            return failure(tool, args, started, "TOOL_ERROR",
                    error.getClass().getSimpleName() + ": " + error.getMessage());
        }
    }

    private McpSchema.CallToolResult failure(String tool, Map<String, Object> args, long started,
                                             String code, String message) {
        String text = message == null || message.isBlank()
                ? "MCP tool " + tool + " завершился ошибкой" : message;
        long durationMs = elapsedMillis(started);
        telemetry.record(tool, args, true, text, durationMs, null);
        log.warn("crm MCP tool={} ok=false code={} durationMs={} error={}",
                tool, code, durationMs, text);
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("error", text);
        body.put("code", code);
        body.put("tool", tool);
        return McpSchema.CallToolResult.builder()
                .structuredContent(body)
                .addTextContent(text)
                .isError(true)
                .build();
    }

    private static Map<String, Object> customerView(CrmCustomer customer) {
        Map<String, Object> view = new LinkedHashMap<>();
        view.put("id", customer.id());
        view.put("name", customer.name());
        view.put("contact", customer.contact());
        view.put("email", customer.email());
        view.put("plan", customer.plan());
        view.put("status", customer.status());
        view.put("since", customer.since());
        view.put("openTickets", customer.openTickets());
        return view;
    }

    private static Map<String, Object> ticketView(CrmTicket ticket) {
        Map<String, Object> view = new LinkedHashMap<>();
        view.put("id", ticket.id());
        view.put("customerId", ticket.customerId());
        view.put("subject", ticket.subject());
        view.put("status", ticket.status());
        view.put("priority", ticket.priority());
        view.put("createdAt", ticket.createdAt());
        return view;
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
            throw new CrmValidationException("Поле " + name + " обязательно и не может быть пустым");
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

    private static Integer optionalInt(Map<String, Object> arguments, String name) {
        Object value = arguments == null ? null : arguments.get(name);
        if (value == null) {
            return null;
        }
        if (value instanceof Number number) {
            return number.intValue();
        }
        String text = String.valueOf(value).strip();
        if (text.isEmpty()) {
            return null;
        }
        try {
            return Integer.parseInt(text);
        } catch (NumberFormatException error) {
            throw new CrmValidationException("Поле " + name + " должно быть целым числом: " + value);
        }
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
        property.put("enum", new ArrayList<>(values));
        return property;
    }
}
