package com.ilyalivingstone.aiadvent.day17.mcp.server;

import static org.assertj.core.api.Assertions.assertThat;

import com.ilyalivingstone.aiadvent.day17.SecretRedactor;
import com.ilyalivingstone.aiadvent.day17.crm.CrmApiClient;
import com.ilyalivingstone.aiadvent.day17.crm.CrmApiException;
import com.ilyalivingstone.aiadvent.day17.crm.CrmCustomer;
import com.ilyalivingstone.aiadvent.day17.crm.CrmNotFoundException;
import com.ilyalivingstone.aiadvent.day17.crm.CrmTicket;
import io.modelcontextprotocol.server.McpServerFeatures;
import io.modelcontextprotocol.spec.McpSchema;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.json.JsonMapper;

/**
 * Инструменты MCP-сервера: схемы/required, реальный вызов mock API внутри
 * execute, ошибки валидации и проброс ошибок REST API как isError.
 */
class CrmMcpToolsTest {

    private final JsonMapper jsonMapper = JsonMapper.builder().build();
    private StubCrmClient crm;
    private McpServerTelemetry telemetry;
    private CrmMcpTools tools;

    @BeforeEach
    void setUp() {
        crm = new StubCrmClient();
        telemetry = new McpServerTelemetry();
        tools = new CrmMcpTools(crm, jsonMapper, telemetry);
    }

    @Test
    void registersFiveToolsWithDescriptionsAndInputSchemas() {
        assertThat(tools.definitions()).extracting(McpSchema.Tool::name)
                .containsExactly("get_customer", "list_customers", "get_customer_tickets",
                        "create_ticket", "crm_summary");
        assertThat(tools.definitions()).allSatisfy(tool -> {
            assertThat(tool.description()).isNotBlank();
            assertThat(tool.inputSchema()).containsEntry("type", "object");
            assertThat(tool.inputSchema()).containsKey("properties");
            assertThat(tool.inputSchema()).containsKey("required");
        });

        Map<String, McpSchema.Tool> byName = new LinkedHashMap<>();
        tools.definitions().forEach(tool -> byName.put(tool.name(), tool));

        assertThat(byName.get("get_customer").inputSchema().get("required"))
                .isEqualTo(List.of("customerId"));
        assertThat(byName.get("get_customer_tickets").inputSchema().get("required"))
                .isEqualTo(List.of("customerId"));
        assertThat(byName.get("create_ticket").inputSchema().get("required"))
                .isEqualTo(List.of("customerId", "subject"));
        assertThat(byName.get("list_customers").inputSchema()).containsEntry("required", List.of());
        assertThat(byName.get("crm_summary").inputSchema()).containsEntry("required", List.of());

        @SuppressWarnings("unchecked")
        Map<String, Object> statusSchema = (Map<String, Object>)
                ((Map<String, Object>) byName.get("list_customers").inputSchema().get("properties"))
                        .get("status");
        assertThat(statusSchema).containsEntry("type", "string");
        assertThat(statusSchema.get("enum")).isEqualTo(List.of("active", "trial", "paused", "churned"));
    }

    @Test
    void getCustomerExecutesMockApiAndReturnsStructuredResult() {
        McpSchema.CallToolResult result = call("get_customer", Map.of("customerId", "C-1001"));

        assertThat(result.isError()).isFalse();
        assertThat(text(result)).contains("ООО «Ромашка»").contains("C-1001");
        assertThat(structured(result)).containsKey("customer");
        assertThat(crm.lastCustomerId).isEqualTo("C-1001");
        assertThat(telemetry.snapshot()).containsEntry("calls", 1L).containsEntry("errors", 0L);
    }

    @Test
    void missingRequiredArgumentIsToolErrorNotCurrentData() {
        McpSchema.CallToolResult result = call("get_customer", Map.of());

        assertThat(result.isError()).isTrue();
        assertThat(text(result)).contains("customerId").contains("обязательный");
        assertThat(structured(result)).containsEntry("code", "INVALID_ARGUMENTS");
        assertThat(crm.lastCustomerId).isNull();
        assertThat(telemetry.snapshot()).containsEntry("errors", 1L);
    }

    @Test
    void unknownCustomerFromMockApiBecomesMcpIsError() {
        crm.notFound = true;

        McpSchema.CallToolResult result = call("get_customer", Map.of("customerId", "C-9999"));

        assertThat(result.isError()).isTrue();
        assertThat(text(result)).contains("C-9999").contains("не найден");
        assertThat(structured(result)).containsEntry("code", "CUSTOMER_NOT_FOUND");
        assertThat(telemetry.snapshot().get("lastError")).asString().contains("C-9999");
    }

    @Test
    void httpErrorFromMockApiIsPropagatedAsMcpIsError() {
        crm.apiError = new CrmApiException(500, "API_ERROR",
                "Ошибка mock CRM API в getCustomer (HTTP 500): внутренняя ошибка");

        McpSchema.CallToolResult result = call("get_customer", Map.of("customerId", "C-1001"));

        assertThat(result.isError()).isTrue();
        assertThat(text(result)).contains("HTTP 500").contains("внутренняя ошибка");
        assertThat(structured(result)).containsEntry("code", "API_ERROR");
    }

    @Test
    void createTicketPassesArgumentsToMockApi() {
        McpSchema.CallToolResult result = call("create_ticket", Map.of(
                "customerId", "C-1002",
                "subject", "Новый тикет из MCP",
                "priority", "high"));

        assertThat(result.isError()).isFalse();
        assertThat(crm.lastCreate).containsEntry("customerId", "C-1002")
                .containsEntry("subject", "Новый тикет из MCP")
                .containsEntry("priority", "high");
        assertThat(text(result)).contains("T-2007");
    }

    @Test
    void telemetryMasksSecretsInArguments() {
        call("get_customer", Map.of("customerId", "C-1001 api_key=sk-supersecret123"));

        String snapshot = telemetry.snapshot().toString();
        assertThat(snapshot).doesNotContain("sk-supersecret123");
        assertThat(snapshot).contains(SecretRedactor.MASK);
    }

    @Test
    void toolSpecificationIsCallableThroughMcpHandler() {
        McpServerFeatures.SyncToolSpecification specification = tools.specifications().stream()
                .filter(spec -> spec.tool().name().equals("crm_summary"))
                .findFirst().orElseThrow();

        McpSchema.CallToolResult result = specification.callHandler().apply(null,
                new McpSchema.CallToolRequest("crm_summary", Map.of()));

        assertThat(result.isError()).isFalse();
        assertThat(structured(result)).containsKey("summary");
    }

    @Test
    void missingRequiredCustomerIdForTicketsIsRejected() {
        McpSchema.CallToolResult result = callWithNullArgs("get_customer_tickets", null);
        assertThat(result.isError()).isTrue();
        assertThat(text(result)).contains("customerId");
    }

    private McpSchema.CallToolResult call(String name, Map<String, Object> arguments) {
        return callWithNullArgs(name, arguments);
    }

    private McpSchema.CallToolResult callWithNullArgs(String name, Map<String, Object> arguments) {
        return tools.specifications().stream()
                .filter(spec -> spec.tool().name().equals(name))
                .findFirst().orElseThrow()
                .callHandler().apply(null, new McpSchema.CallToolRequest(name, arguments));
    }

    private static String text(McpSchema.CallToolResult result) {
        return ((McpSchema.TextContent) result.content().getFirst()).text();
    }

    private static Map<String, Object> structured(McpSchema.CallToolResult result) {
        @SuppressWarnings("unchecked")
        Map<String, Object> value = (Map<String, Object>) result.structuredContent();
        return value;
    }

    private static final class StubCrmClient implements CrmApiClient {

        private String lastCustomerId;
        private boolean notFound;
        private CrmApiException apiError;
        private Map<String, Object> lastCreate;

        @Override
        public List<CrmCustomer> listCustomers(String status) {
            return List.of(new CrmCustomer("C-1001", "Анна Петрова", "ООО «Ромашка»",
                    "anna@romashka.example", "active", "pro", "2024-03-12",
                    List.of("vip"), 1));
        }

        @Override
        public CrmCustomer getCustomer(String customerId) {
            lastCustomerId = customerId;
            if (apiError != null) {
                throw apiError;
            }
            if (notFound) {
                throw new CrmNotFoundException(customerId);
            }
            return new CrmCustomer("C-1001", "Анна Петрова", "ООО «Ромашка»",
                    "anna@romashka.example", "active", "pro", "2024-03-12",
                    List.of("vip", "support"), 1);
        }

        @Override
        public List<CrmTicket> getTickets(String customerId) {
            if (notFound) {
                throw new CrmNotFoundException(customerId);
            }
            return List.of(new CrmTicket("T-2001", customerId, "Не приходит отчёт по API",
                    "open", "high", "2026-11-20T09:00:00Z", "Анна Петрова"));
        }

        @Override
        public CrmTicket createTicket(String customerId, String subject, String priority) {
            Map<String, Object> create = new LinkedHashMap<>();
            create.put("customerId", customerId);
            create.put("subject", subject);
            create.put("priority", priority);
            lastCreate = create;
            return new CrmTicket("T-2007", customerId, subject, "open",
                    priority == null ? "normal" : priority, "2026-11-24T12:00:00Z", "Игорь Соколов");
        }

        @Override
        public Map<String, Object> summary() {
            return Map.of("customers", 5, "tickets", 6);
        }

        @Override
        public String baseUrl() {
            return "http://127.0.0.1:8095";
        }
    }
}
