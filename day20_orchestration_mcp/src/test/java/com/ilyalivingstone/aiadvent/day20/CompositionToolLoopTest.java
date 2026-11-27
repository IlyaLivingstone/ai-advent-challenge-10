package com.ilyalivingstone.aiadvent.day20;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyList;
import static org.mockito.Mockito.when;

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
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/**
 * Проверяет именно вызов модели через обычный tool-loop: модель возвращает
 * tool_call на mcp__composition__run_pipeline, backend выполняет цепочку,
 * возвращает модели фактический tool result, модель формулирует обычный ответ.
 * Реальный LLM заменён моком, MCP-клиент и MCP-сервер — настоящие.
 */
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT, properties = {
        "app.agent.storage-dir=target/test-day20-tool-loop-sessions",
        "app.memory.dir=target/test-day20-tool-loop-memory",
        "app.invariants.dir=target/test-day20-tool-loop-invariants",
        "app.profile.dir=target/test-day20-tool-loop-profiles",
        "app.model-log.file=target/test-day20-tool-loop/model-requests.jsonl",
        "app.composition.definitions-file=target/test-day20-tool-loop/pipeline-definitions.json",
        "app.composition.files-dir=target/test-day20-tool-loop/files",
        "app.mcp.enabled=true",
        "app.mcp.auto-connect=true",
        "app.mcp.transport=http",
        "app.mcp.server-name=composition",
        "app.mcp.reconnect-attempts=1",
        "app.mcp.reconnect-delay=1ms",
        "app.mcp.request-timeout=30s",
        "app.mcp.initialization-timeout=10s"
})
class CompositionToolLoopTest {

    @LocalServerPort
    private int port;

    @MockitoBean
    private AgentLlmClient llmClient;

    @Autowired
    private InvariantService invariantService;

    @Autowired
    private JsonMapper jsonMapper;

    private final HttpClient http = HttpClient.newBuilder()
            .connectTimeout(Duration.ofSeconds(5))
            .build();

    @BeforeEach
    void resetInvariants() {
        invariantService.reset("TEST");
    }

    @Test
    void modelCallsRunPipelineAndGetsActualResultInNormalChat() throws Exception {
        String pipelineArguments = "{\"definitionId\":\"knowledge-report\","
                + "\"input\":\"MCP композиция инструментов\"}";
        when(llmClient.chatStream(anyList(), anyList(), any(AgentLlmClient.StreamListener.class)))
                .thenReturn(
                        turn("", List.of(new ToolCall("call-pipeline",
                                "run_pipeline", pipelineArguments))),
                        turn("Пайплайн завершён: сводка сохранена в файл.", List.of())
                );

        String sessionId = createSession();
        String body = chat(sessionId, "Обработай тему MCP и композиции через пайплайн knowledge-report");

        assertThat(body)
                .contains("event:tool_call")
                .contains("run_pipeline")
                .contains("event:tool_result")
                .contains("\"ok\":true")
                .contains("event:pipeline_trace")
                .contains("\"status\":\"completed\"")
                .contains("search")
                .contains("summarize")
                .contains("saveToFile")
                .contains("event:assistant_done")
                .contains("Пайплайн завершён");

        JsonNode history = jsonMapper.readTree(get("/api/agent/history?sessionId=" + sessionId));
        JsonNode messages = history.path("messages");
        boolean toolResultStored = false;
        boolean finalAnswerStored = false;
        for (JsonNode message : messages) {
            if ("tool".equals(message.path("role").asString())
                    && "run_pipeline".equals(message.path("name").asString())) {
                toolResultStored = message.path("content").asString().contains("completed");
            }
            if ("assistant".equals(message.path("role").asString())
                    && message.path("content").asString().contains("Пайплайн завершён")) {
                finalAnswerStored = true;
            }
        }
        assertThat(toolResultStored).as("tool result с фактическим статусом сохранён в сессии").isTrue();
        assertThat(finalAnswerStored).as("итоговый ответ модели сохранён как обычное сообщение").isTrue();

        JsonNode files = jsonMapper.readTree(get("/api/composition/files"));
        assertThat(files.path("count").asInt()).isGreaterThanOrEqualTo(1);

        JsonNode status = jsonMapper.readTree(get("/api/composition/status"));
        assertThat(status.has("runs")).isFalse();
        assertThat(status.path("mcp").path("state").asString()).isEqualTo("READY");
    }

    private LlmTurn turn(String content, List<ToolCall> calls) {
        return new LlmTurn(
                new LlmReply(content, "", calls),
                "{\"model\":\"mock\"}",
                "{\"mock\":true}",
                new TokenUsage(10, 5, 15)
        );
    }

    private String createSession() throws Exception {
        HttpRequest request = HttpRequest.newBuilder(URI.create(baseUrl() + "/api/agent/sessions"))
                .timeout(Duration.ofSeconds(10))
                .POST(HttpRequest.BodyPublishers.ofString("{}", StandardCharsets.UTF_8))
                .header("Content-Type", "application/json")
                .build();
        HttpResponse<String> response = http.send(request,
                HttpResponse.BodyHandlers.ofString(StandardCharsets.UTF_8));
        return jsonMapper.readTree(response.body()).path("sessionId").asString();
    }

    private String chat(String sessionId, String message) throws Exception {
        Map<String, Object> payload = new LinkedHashMap<>();
        payload.put("sessionId", sessionId);
        payload.put("message", message);
        HttpRequest request = HttpRequest.newBuilder(URI.create(baseUrl() + "/api/agent/chat"))
                .timeout(Duration.ofSeconds(60))
                .POST(HttpRequest.BodyPublishers.ofString(
                        jsonMapper.writeValueAsString(payload), StandardCharsets.UTF_8))
                .header("Content-Type", "application/json")
                .header("Accept", "text/event-stream")
                .build();
        HttpResponse<String> response = http.send(request,
                HttpResponse.BodyHandlers.ofString(StandardCharsets.UTF_8));
        assertThat(response.statusCode()).isEqualTo(200);
        return response.body();
    }

    private String get(String path) throws Exception {
        HttpRequest request = HttpRequest.newBuilder(URI.create(baseUrl() + path))
                .timeout(Duration.ofSeconds(10))
                .GET()
                .build();
        return http.send(request, HttpResponse.BodyHandlers.ofString(StandardCharsets.UTF_8)).body();
    }

    private String baseUrl() {
        return "http://127.0.0.1:" + port;
    }
}
