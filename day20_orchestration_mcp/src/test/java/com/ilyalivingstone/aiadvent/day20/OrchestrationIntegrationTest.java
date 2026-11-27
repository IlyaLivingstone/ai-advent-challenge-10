package com.ilyalivingstone.aiadvent.day20;

import static org.assertj.core.api.Assertions.assertThat;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.server.LocalServerPort;
import tools.jackson.databind.json.JsonMapper;

@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT, properties = {
        "app.orchestration.auto-connect=true",
        "app.orchestration.servers.filesystem.enabled=false",
        "app.orchestration.reconnect-attempts=1",
        "app.agent.storage-dir=target/test-orchestration/sessions",
        "app.memory.dir=target/test-orchestration/memory",
        "app.profile.dir=target/test-orchestration/profiles",
        "app.invariants.dir=target/test-orchestration/invariants",
        "app.model-log.file=target/test-orchestration/model-requests.jsonl",
        "app.orchestration.report.dir=target/test-orchestration/files"
})
class OrchestrationIntegrationTest {

    @LocalServerPort
    int port;

    private final HttpClient http = HttpClient.newBuilder()
            .connectTimeout(Duration.ofSeconds(5)).build();

    @org.springframework.beans.factory.annotation.Autowired
    JsonMapper jsonMapper;

    @Test
    void ownServersExposeUnifiedCatalogCollisionAndHonestFilesystemStop() throws Exception {
        Map<String, Object> status = awaitReady();
        assertThat(status.get("readyCount")).isEqualTo(2);
        assertThat(status.get("toolCount")).isEqualTo(6);

        Map<String, Object> tools = get("/api/orchestration/tools");
        assertThat(tools.get("count")).isEqualTo(6);
        assertThat((List<?>) tools.get("servers")).hasSize(2);
        assertThat(tools.get("servers").toString()).contains("projects", "crm");
        assertThat(tools.toString()).contains("mcp__projects__search", "mcp__crm__search",
                "remoteName=search", "collisions");
        assertThat((List<?>) tools.get("collisions")).hasSize(1);

        Map<String, Object> meta = get("/api/agent/meta");
        assertThat(meta.toString()).contains("mcp__projects__search", "mcp__crm__get_customer");

        Map<String, Object> scenario = post("/api/orchestration/scenario", Map.of("mode", "normal"));
        assertThat(scenario.get("ok")).isEqualTo(false);
        assertThat(scenario.get("stopReason")).isEqualTo("filesystem:write_file:unavailable");
        assertThat(scenario.get("report")).isNull();
        assertThat(scenario.toString()).contains("mcp__projects__search",
                "mcp__projects__get_project", "mcp__crm__get_customer",
                "mcp__crm__get_customer_tickets", "mcp__filesystem__write_file");

        post("/api/orchestration/connections/crm/shutdown", null);
        Map<String, Object> afterShutdown = get("/api/orchestration/status");
        assertThat(afterShutdown.get("toolCount")).isEqualTo(2);
        assertThat(afterShutdown.toString()).contains("name=crm", "state=CLOSED");

        post("/api/orchestration/connections/crm/reconnect", null);
        Map<String, Object> afterReconnect = get("/api/orchestration/status");
        assertThat(afterReconnect.get("toolCount")).isEqualTo(6);
        assertThat(afterReconnect.toString()).contains("name=crm", "state=READY");

        Map<String, Object> simulated = post(
                "/api/orchestration/connections/crm/simulate-failure", null);
        assertThat(simulated.get("simulated")).isEqualTo(true);
        Map<String, Object> afterSimulation = get("/api/orchestration/status");
        assertThat(afterSimulation.get("failedCount")).isEqualTo(1);
        assertThat(afterSimulation.get("toolCount")).isEqualTo(6);
        assertThat(afterSimulation.toString()).contains("name=crm", "state=FAILED");
        post("/api/orchestration/connections/crm/reconnect", null);
        assertThat(get("/api/orchestration/status").get("readyCount")).isEqualTo(2);

        Map<String, Object> created = post("/api/agent/sessions", null);
        String sessionId = String.valueOf(created.get("sessionId"));
        String scenarioNote = "### Длинный сценарий MCP\n**Итог:** успешно";
        Map<String, Object> saved = post("/api/agent/scenario-note",
                Map.of("sessionId", sessionId, "text", scenarioNote));
        assertThat(saved.get("status")).isEqualTo("saved");
        @SuppressWarnings("unchecked")
        Map<String, Object> history = get("/api/agent/history?sessionId=" + sessionId);
        assertThat(history.toString()).contains("Длинный сценарий MCP");
    }

    private Map<String, Object> awaitReady() throws Exception {
        Map<String, Object> last = Map.of();
        for (int attempt = 0; attempt < 80; attempt++) {
            last = get("/api/orchestration/status");
            if (Integer.valueOf(2).equals(last.get("readyCount"))) {
                return last;
            }
            Thread.sleep(250);
        }
        throw new AssertionError("projects/crm не стали READY: " + last);
    }

    @SuppressWarnings("unchecked")
    private Map<String, Object> get(String path) throws Exception {
        HttpResponse<String> response = http.send(HttpRequest.newBuilder(
                        URI.create("http://127.0.0.1:" + port + path)).GET().build(),
                HttpResponse.BodyHandlers.ofString());
        assertThat(response.statusCode()).as(path).isEqualTo(200);
        return jsonMapper.readValue(response.body(), Map.class);
    }

    @SuppressWarnings("unchecked")
    private Map<String, Object> post(String path, Object body) throws Exception {
        String json = body == null ? "" : jsonMapper.writeValueAsString(body);
        HttpResponse<String> response = http.send(HttpRequest.newBuilder(
                        URI.create("http://127.0.0.1:" + port + path))
                        .header("Content-Type", "application/json")
                        .POST(HttpRequest.BodyPublishers.ofString(json)).build(),
                HttpResponse.BodyHandlers.ofString());
        assertThat(response.statusCode()).as(path + " " + response.body()).isEqualTo(200);
        return jsonMapper.readValue(response.body(), Map.class);
    }
}
