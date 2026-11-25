package com.ilyalivingstone.aiadvent.day18;

import static org.assertj.core.api.Assertions.assertThat;

import com.ilyalivingstone.aiadvent.day18.mcp.McpClientService;
import com.ilyalivingstone.aiadvent.day18.scheduler.RunRecord;
import com.ilyalivingstone.aiadvent.day18.scheduler.RunStore;
import com.ilyalivingstone.aiadvent.day18.scheduler.SummaryStore;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.server.LocalServerPort;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/**
 * Интеграционная проверка собственного MCP-сервера Day 18: официальный
 * MCP-клиент подключается к {@code /mcp}, проходит initialize, tools/list и
 * tools/call, а данные сохраняются и читаются из реального JSON-хранилища
 * через REST mock API.
 */
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT, properties = {
        "app.agent.storage-dir=target/test-day18-self-sessions",
        "app.memory.dir=target/test-day18-self-memory",
        "app.invariants.dir=target/test-day18-self-invariants",
        "app.profile.dir=target/test-day18-self-profiles",
        "app.model-log.file=target/test-day18-self-model-requests.jsonl",
        "app.scheduler.dir=target/test-day18-self-scheduler",
        "app.mcp.enabled=true",
        "app.mcp.auto-connect=false",
        "app.mcp.transport=http",
        "app.mcp.server-name=scheduler",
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
    private RunStore runStore;

    @Autowired
    private SummaryStore summaryStore;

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
    void initializesAndListsSchedulerToolsThroughOfficialClient() {
        Map<String, Object> status = mcp.status();
        assertThat(status).containsEntry("state", "READY")
                .containsEntry("serverName", "scheduler")
                .containsEntry("transport", "http")
                .containsEntry("connected", true)
                .containsEntry("toolCount", 5);
        assertThat(status.get("url")).asString().endsWith("/mcp");
        @SuppressWarnings("unchecked")
        Map<String, Object> serverInfo = (Map<String, Object>) status.get("serverInfo");
        assertThat(serverInfo).containsEntry("name", "scheduler-data-server")
                .containsEntry("version", "1.0.0");
        assertThat(serverInfo.get("protocolVersion")).asString().isNotBlank();
        assertThat(mcp.toolsView()).extracting(view -> view.get("name"))
                .containsExactly("mcp__scheduler__get_periodic_data",
                        "mcp__scheduler__save_run_result",
                        "mcp__scheduler__read_run_results",
                        "mcp__scheduler__save_summary",
                        "mcp__scheduler__read_summary");
        assertThat(status.get("rejectedTools")).asList().isEmpty();
    }

    @Test
    void getPeriodicDataIsDeterministicForMinuteWindowAndChangesOverTime() {
        Instant at = Instant.parse("2026-11-25T12:34:15Z");
        Map<String, Object> first = mcp.call("mcp__scheduler__get_periodic_data",
                Map.of("at", at.toString(), "taskId", "sensor-task"));
        Map<String, Object> second = mcp.call("mcp__scheduler__get_periodic_data",
                Map.of("at", at.toString(), "taskId", "sensor-task"));
        Map<String, Object> later = mcp.call("mcp__scheduler__get_periodic_data",
                Map.of("at", at.plusSeconds(60).toString(), "taskId", "sensor-task"));

        assertThat(first).containsEntry("ok", true).containsEntry("isError", false);
        Map<String, Object> structured = structured(first);
        assertThat(structured).containsEntry("source", "mock-sensor-station-7")
                .containsEntry("taskId", "sensor-task")
                .containsKey("temperatureC").containsKey("co2Ppm");
        assertThat(structured.get("observedAt")).asString().isEqualTo("2026-11-25T12:34:00Z");
        assertThat(structured.get("temperatureC")).isEqualTo(structured(second).get("temperatureC"));
        assertThat(structured.get("sequence")).isNotEqualTo(structured(later).get("sequence"));
    }

    @Test
    void saveAndReadRunResultsThroughMcpAndJsonStore() {
        String taskId = "mcp-task-" + UUID.randomUUID();
        String runId = UUID.randomUUID().toString();
        Instant now = Instant.now();

        Map<String, Object> traceEntry = new LinkedHashMap<>();
        traceEntry.put("at", now.toString());
        traceEntry.put("tool", "mcp__scheduler__get_periodic_data");
        traceEntry.put("remoteName", "get_periodic_data");
        traceEntry.put("source", "mcp");
        traceEntry.put("arguments", Map.of("taskId", taskId));
        traceEntry.put("ok", true);
        traceEntry.put("resultPreview", "{temperatureC: 21.5}");
        traceEntry.put("durationMs", 12);

        Map<String, Object> save = mcp.call("mcp__scheduler__save_run_result", Map.of(
                "taskId", taskId,
                "taskName", "MCP integration sensor task",
                "runId", runId,
                "timestamp", now.toString(),
                "status", "SUCCESS",
                "result", "Температура 21.5 °C, норма",
                "toolTrace", List.of(traceEntry),
                "source", "manual"
        ));
        assertThat(save).containsEntry("ok", true);
        assertThat(structured(save)).containsEntry("runId", runId)
                .containsEntry("taskId", taskId)
                .containsEntry("status", "SUCCESS");

        RunRecord stored = runStore.find(runId).orElseThrow();
        assertThat(stored.result()).contains("21.5").contains("норма");
        assertThat(stored.toolTrace()).hasSize(1);
        assertThat(stored.toolTrace().get(0).tool())
                .isEqualTo("mcp__scheduler__get_periodic_data");

        Map<String, Object> read = mcp.call("mcp__scheduler__read_run_results", Map.of(
                "taskId", taskId,
                "from", now.minusSeconds(60).toString(),
                "to", now.plusSeconds(60).toString()
        ));
        assertThat(read).containsEntry("ok", true);
        Map<String, Object> readData = structured(read);
        assertThat(readData).containsEntry("count", 1);
        assertThat(((List<?>) readData.get("runIds")).stream().map(String::valueOf)).containsExactly(runId);
    }

    @Test
    void saveAndReadSummaryWithAllRunIdsThroughMcp() {
        String taskId = "mcp-summary-task-" + UUID.randomUUID();
        String runId1 = UUID.randomUUID().toString();
        String runId2 = UUID.randomUUID().toString();
        String summaryId = UUID.randomUUID().toString();
        Instant now = Instant.now();
        for (String runId : List.of(runId1, runId2)) {
            assertThat(mcp.call("mcp__scheduler__save_run_result", Map.of(
                    "taskId", taskId,
                    "runId", runId,
                    "timestamp", now.toString(),
                    "status", "SUCCESS",
                    "result", "показания " + runId
            ))).containsEntry("ok", true);
        }

        Map<String, Object> save = mcp.call("mcp__scheduler__save_summary", Map.of(
                "taskId", taskId,
                "summaryId", summaryId,
                "from", now.minusSeconds(60).toString(),
                "to", now.plusSeconds(60).toString(),
                "runIds", List.of(runId1, runId2),
                "content", "Оба запуска в норме; runIds " + runId1 + ", " + runId2,
                "model", "test-model"
        ));
        assertThat(save).containsEntry("ok", true);
        assertThat(structured(save)).containsEntry("summaryId", summaryId);
        assertThat(summaryStore.find(summaryId)).isPresent()
                .get().satisfies(summary -> {
                    assertThat(summary.runIds()).containsExactly(runId1, runId2);
                    assertThat(summary.runCount()).isEqualTo(2);
                });

        Map<String, Object> read = mcp.call("mcp__scheduler__read_summary",
                Map.of("summaryId", summaryId));
        assertThat(read).containsEntry("ok", true);
        Map<String, Object> data = structured(read);
        assertThat(data).containsEntry("count", 1);
        @SuppressWarnings("unchecked")
        List<Map<String, Object>> summaries = (List<Map<String, Object>>) data.get("summaries");
        assertThat(summaries).hasSize(1);
        assertThat(((List<?>) summaries.get(0).get("runIds")).stream().map(String::valueOf))
                .containsExactly(runId1, runId2);
    }

    @Test
    void missingRequiredParameterIsReportedAsMcpToolError() {
        long errorsBefore = (long) mcp.status().get("toolErrors");

        Map<String, Object> result = mcp.call("mcp__scheduler__save_run_result",
                Map.of("taskId", "t", "result", "no run id"));

        assertThat(result).containsEntry("ok", false).containsEntry("isError", true);
        assertThat(result.get("error")).asString().contains("runId");
        assertThat((long) mcp.status().get("toolErrors")).isGreaterThan(errorsBefore);
        assertThat(mcp.state()).isEqualTo(McpClientService.State.READY);
    }

    @Test
    void mixedLocalAndMcpRequestBodiesAreRedacted() {
        List<ToolDefinition> definitions = toolRegistry.definitions();
        assertThat(definitions).hasSize(11);
        assertThat(definitions).extracting(ToolDefinition::name)
                .contains("calculate", "mcp__scheduler__get_periodic_data",
                        "mcp__scheduler__save_run_result");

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
                .contains("mcp__scheduler__get_periodic_data")
                .contains("calculate");
        @SuppressWarnings("unchecked")
        List<Map<String, Object>> tools = (List<Map<String, Object>>) view.request().get("tools");
        List<String> names = tools.stream().map(tool -> {
            @SuppressWarnings("unchecked")
            Map<String, Object> function = (Map<String, Object>) tool.get("function");
            return String.valueOf(function.get("name"));
        }).toList();
        assertThat(names).contains("current_time", "calculate", "mcp__scheduler__get_periodic_data",
                "mcp__scheduler__save_run_result", "mcp__scheduler__read_run_results",
                "mcp__scheduler__save_summary", "mcp__scheduler__read_summary");
    }

    @Test
    void serverDiagnosticsCallUsesRealMcpClient() throws Exception {
        HttpResponse<String> response = post("/api/mcp-server/call", """
                {"tool":"get_periodic_data","arguments":{"at":"2026-11-25T12:34:15Z","taskId":"diag"}}
                """);
        assertThat(response.statusCode()).isEqualTo(200);
        JsonNode json = jsonMapper.readTree(response.body());
        assertThat(json.path("ok").asBoolean()).isTrue();
        assertThat(json.path("via").asString()).isEqualTo("mcp-client");
        assertThat(json.path("tool").asString()).isEqualTo("mcp__scheduler__get_periodic_data");
        assertThat(json.path("server").asString()).isEqualTo("scheduler-data-server");
        assertThat(json.path("structuredContent").path("source").asString())
                .isEqualTo("mock-sensor-station-7");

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
                .isEqualTo("scheduler-data-server");
        assertThat(json.path("result").path("capabilities").path("tools").isObject()).isTrue();
    }

    @SuppressWarnings("unchecked")
    private static Map<String, Object> structured(Map<String, Object> result) {
        Object structured = result.get("structuredContent");
        assertThat(structured).as("MCP tool должен вернуть structuredContent").isInstanceOf(Map.class);
        return (Map<String, Object>) structured;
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
