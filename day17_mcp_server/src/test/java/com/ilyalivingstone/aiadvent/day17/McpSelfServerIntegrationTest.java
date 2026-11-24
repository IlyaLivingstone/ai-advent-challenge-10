package com.ilyalivingstone.aiadvent.day17;

import static org.assertj.core.api.Assertions.assertThat;

import com.ilyalivingstone.aiadvent.day17.mcp.McpClientService;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.server.LocalServerPort;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/**
 * Интеграционная проверка собственного MCP-сервера: официальный MCP-клиент
 * подключается к {@code /mcp} этого же приложения, проходит initialize,
 * tools/list и tools/call, а данные приходят из реального REST mock CRM API.
 */
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT, properties = {
        "app.agent.storage-dir=target/test-day17-self-sessions",
        "app.memory.dir=target/test-day17-self-memory",
        "app.invariants.dir=target/test-day17-self-invariants",
        "app.profile.dir=target/test-day17-self-profiles",
        "app.model-log.file=target/test-day17-self-model-requests.jsonl",
        "app.mcp.enabled=true",
        "app.mcp.auto-connect=false",
        "app.mcp.transport=http",
        "app.mcp.server-name=crm",
        "app.mcp.reconnect-attempts=1",
        "app.mcp.reconnect-delay=1ms",
        "app.mcp.request-timeout=10s",
        "app.mcp.initialization-timeout=10s"
})
class McpSelfServerIntegrationTest {

    @LocalServerPort
    private int port;

    @Autowired
    private McpClientService mcp;

    @Autowired
    private ToolRegistry toolRegistry;

    @Autowired
    private ModelRequestLog requestLog;

    @Autowired
    private JsonMapper jsonMapper;

    private final HttpClient http = HttpClient.newBuilder()
            .connectTimeout(Duration.ofSeconds(5))
            .build();

    @BeforeEach
    void connectToOwnServer() {
        if (mcp.state() != McpClientService.State.READY) {
            assertThat(mcp.connect(true))
                    .as("MCP-клиент должен подключиться к собственному /mcp; lastError=%s",
                            mcp.status().get("lastError"))
                    .isTrue();
        }
    }

    @Test
    void initializesAndListsCrmToolsThroughOfficialClient() {
        Map<String, Object> status = mcp.status();
        assertThat(status).containsEntry("state", "READY")
                .containsEntry("serverName", "crm")
                .containsEntry("transport", "http")
                .containsEntry("connected", true)
                .containsEntry("toolCount", 5);
        assertThat(status.get("url")).asString().endsWith("/mcp");
        @SuppressWarnings("unchecked")
        Map<String, Object> serverInfo = (Map<String, Object>) status.get("serverInfo");
        assertThat(serverInfo).containsEntry("name", "crm-mock-server")
                .containsEntry("version", "1.0.0");
        assertThat(serverInfo.get("protocolVersion")).asString().isNotBlank();
        assertThat(mcp.toolsView()).extracting(view -> view.get("name"))
                .containsExactly("mcp__crm__get_customer", "mcp__crm__list_customers",
                        "mcp__crm__get_customer_tickets", "mcp__crm__create_ticket",
                        "mcp__crm__crm_summary");
        assertThat(status.get("rejectedTools")).asList().isEmpty();
    }

    @Test
    void callsGetCustomerAndTicketsThroughMcp() {
        Map<String, Object> customer = mcp.call("mcp__crm__get_customer", Map.of("customerId", "C-1001"));

        assertThat(customer).containsEntry("ok", true).containsEntry("isError", false);
        assertThat(customer.get("result")).asString()
                .contains("ООО «Ромашка»").contains("C-1001").contains("openTickets");
        @SuppressWarnings("unchecked")
        Map<String, Object> structured = (Map<String, Object>) customer.get("structuredContent");
        @SuppressWarnings("unchecked")
        Map<String, Object> profile = (Map<String, Object>) structured.get("customer");
        assertThat(profile).containsEntry("company", "ООО «Ромашка»")
                .containsEntry("openTickets", 1);

        Map<String, Object> tickets = mcp.call("mcp__crm__get_customer_tickets",
                Map.of("customerId", "C-1001"));
        assertThat(tickets).containsEntry("ok", true);
        assertThat(tickets.get("result")).asString().contains("T-2001").contains("T-2002");
    }

    @Test
    void missingRequiredParameterIsReportedAsMcpToolError() {
        long errorsBefore = (long) mcp.status().get("toolErrors");

        Map<String, Object> result = mcp.call("mcp__crm__get_customer", Map.of());

        assertThat(result).containsEntry("ok", false).containsEntry("isError", true);
        assertThat(result.get("error")).asString().contains("customerId");
        assertThat((long) mcp.status().get("toolErrors")).isGreaterThan(errorsBefore);
        assertThat(mcp.state()).isEqualTo(McpClientService.State.READY);
    }

    @Test
    void restApiErrorPropagatesThroughMcp() {
        Map<String, Object> result = mcp.call("mcp__crm__get_customer", Map.of("customerId", "C-9999"));

        assertThat(result).containsEntry("ok", false).containsEntry("isError", true);
        assertThat(result.get("error")).asString()
                .contains("HTTP 404").contains("C-9999").contains("не найден");
        @SuppressWarnings("unchecked")
        Map<String, Object> structured = (Map<String, Object>) result.get("structuredContent");
        assertThat(structured).containsEntry("code", "CUSTOMER_NOT_FOUND");
        assertThat(mcp.state()).isEqualTo(McpClientService.State.READY);
    }

    @Test
    void createTicketReachesRestMockApi() throws Exception {
        Map<String, Object> result = mcp.call("mcp__crm__create_ticket", Map.of(
                "customerId", "C-1003",
                "subject", "Интеграционный тикет через MCP",
                "priority", "high"));

        assertThat(result).containsEntry("ok", true);
        @SuppressWarnings("unchecked")
        Map<String, Object> structured = (Map<String, Object>) result.get("structuredContent");
        @SuppressWarnings("unchecked")
        Map<String, Object> ticket = (Map<String, Object>) structured.get("ticket");
        assertThat(ticket).containsEntry("customerId", "C-1003")
                .containsEntry("priority", "high")
                .containsEntry("subject", "Интеграционный тикет через MCP");
        String ticketId = String.valueOf(ticket.get("id"));

        JsonNode restTickets = jsonMapper.readTree(get("/api/crm/customers/C-1003/tickets"));
        assertThat(restTickets.isArray()).isTrue();
        boolean found = false;
        for (JsonNode item : restTickets) {
            if (ticketId.equals(item.path("id").asString())) {
                found = true;
            }
        }
        assertThat(found).as("созданный через MCP тикет виден в REST mock API").isTrue();
    }

    @Test
    void mixedLocalAndMcpRequestBodiesAreRedacted() {
        List<ToolDefinition> definitions = toolRegistry.definitions();
        assertThat(definitions).hasSize(11);
        assertThat(definitions).extracting(ToolDefinition::name)
                .contains("calculate", "mcp__crm__get_customer", "mcp__crm__create_ticket");

        Map<String, Object> body = new LinkedHashMap<>();
        body.put("model", "deepseek-flash");
        body.put("messages", List.of(
                Map.of("role", "system", "content", "Ты агент"),
                Map.of("role", "user", "content", "Мой api_key=sk-integration-secret123")));
        body.put("tools", definitions.stream().map(ToolDefinition::toOpenAi).toList());
        String requestJson = jsonMapper.writeValueAsString(body);

        ModelRequestLog.ModelRequestView view = requestLog.capture("integration-session", 1, requestJson);

        assertThat(view.toolCount()).isEqualTo(11);
        assertThat(view.redacted()).isTrue();
        assertThat(view.secretsFound()).isTrue();
        String stored = jsonMapper.writeValueAsString(view.request());
        assertThat(stored).doesNotContain("sk-integration-secret123")
                .contains(SecretRedactor.MASK)
                .contains("mcp__crm__get_customer")
                .contains("calculate");
        @SuppressWarnings("unchecked")
        List<Map<String, Object>> tools = (List<Map<String, Object>>) view.request().get("tools");
        List<String> names = tools.stream().map(tool -> {
            @SuppressWarnings("unchecked")
            Map<String, Object> function = (Map<String, Object>) tool.get("function");
            return String.valueOf(function.get("name"));
        }).toList();
        assertThat(names).contains("current_time", "calculate", "mcp__crm__get_customer",
                "mcp__crm__list_customers", "mcp__crm__get_customer_tickets",
                "mcp__crm__create_ticket", "mcp__crm__crm_summary");
    }

    @Test
    void serverDiagnosticsCallUsesRealMcpClient() throws Exception {
        HttpResponse<String> response = post("/api/mcp-server/call", """
                {"tool":"get_customer","arguments":{"customerId":"C-1001"}}
                """);
        assertThat(response.statusCode()).isEqualTo(200);
        JsonNode json = jsonMapper.readTree(response.body());
        assertThat(json.path("ok").asBoolean()).isTrue();
        assertThat(json.path("via").asString()).isEqualTo("mcp-client");
        assertThat(json.path("tool").asString()).isEqualTo("mcp__crm__get_customer");
        assertThat(json.path("server").asString()).isEqualTo("crm-mock-server");
        assertThat(json.path("structuredContent").path("customer").path("company").asString())
                .isEqualTo("ООО «Ромашка»");

        JsonNode tools = jsonMapper.readTree(get("/api/mcp-server/tools"));
        assertThat(tools.path("count").asInt()).isEqualTo(5);
        assertThat(tools.path("clientState").asString()).isEqualTo("READY");

        JsonNode status = jsonMapper.readTree(get("/api/mcp-server/status"));
        assertThat(status.path("client").path("state").asString()).isEqualTo("READY");
        assertThat(status.path("server").path("toolCount").asInt()).isEqualTo(5);
        assertThat(status.path("telemetry").path("calls").asLong()).isGreaterThan(0);
        assertThat(status.path("telemetry").path("recent").isArray()).isTrue();
    }

    @Test
    void mcpEndpointAnswersRawInitializeRequest() throws Exception {
        HttpResponse<String> response = post("/mcp", """
                {"jsonrpc":"2.0","id":1,"method":"initialize","params":{
                  "protocolVersion":"2025-11-25",
                  "capabilities":{},
                  "clientInfo":{"name":"raw-test","version":"1.0.0"}}}
                """, true);

        assertThat(response.statusCode()).isEqualTo(200);
        JsonNode json = jsonMapper.readTree(response.body());
        assertThat(json.path("result").path("serverInfo").path("name").asString())
                .isEqualTo("crm-mock-server");
        assertThat(json.path("result").path("capabilities").path("tools").isObject()).isTrue();
    }

    private String get(String path) throws Exception {
        HttpRequest request = HttpRequest.newBuilder(URI.create(baseUrl() + path))
                .timeout(Duration.ofSeconds(10))
                .GET()
                .build();
        return http.send(request, HttpResponse.BodyHandlers.ofString(StandardCharsets.UTF_8)).body();
    }

    private HttpResponse<String> post(String path, String body) throws Exception {
        return post(path, body, false);
    }

    private HttpResponse<String> post(String path, String body, boolean mcpHeaders) throws Exception {
        HttpRequest.Builder builder = HttpRequest.newBuilder(URI.create(baseUrl() + path))
                .timeout(Duration.ofSeconds(10))
                .header("Content-Type", "application/json")
                .POST(HttpRequest.BodyPublishers.ofString(body, StandardCharsets.UTF_8));
        if (mcpHeaders) {
            builder.header("Accept", "application/json, text/event-stream");
        }
        return http.send(builder.build(), HttpResponse.BodyHandlers.ofString(StandardCharsets.UTF_8));
    }

    private String baseUrl() {
        return "http://127.0.0.1:" + port;
    }
}
