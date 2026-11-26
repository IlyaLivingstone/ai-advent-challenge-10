package com.ilyalivingstone.aiadvent.day19;

import static org.assertj.core.api.Assertions.assertThat;

import com.ilyalivingstone.aiadvent.day19.mcp.McpClientService;
import java.io.IOException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.http.HttpStatus;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/**
 * Интеграционная проверка Day 19: официальный MCP-клиент подключается к
 * собственному {@code /mcp}, видит run_pipeline в tools/list, а run_pipeline
 * сам выполняет search → summarize → saveToFile через MCP и передаёт
 * фактические данные. Пустой search и ошибка summarize останавливают цепочку.
 */
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT, properties = {
        "app.agent.storage-dir=target/test-day19-composition-sessions",
        "app.memory.dir=target/test-day19-composition-memory",
        "app.invariants.dir=target/test-day19-composition-invariants",
        "app.profile.dir=target/test-day19-composition-profiles",
        "app.model-log.file=target/test-day19-composition/model-requests.jsonl",
        "app.composition.definitions-file=target/test-day19-composition/pipeline-definitions.json",
        "app.composition.files-dir=target/test-day19-composition/files",
        "app.mcp.enabled=true",
        "app.mcp.auto-connect=false",
        "app.mcp.transport=http",
        "app.mcp.server-name=composition",
        "app.mcp.reconnect-attempts=1",
        "app.mcp.reconnect-delay=1ms",
        "app.mcp.request-timeout=30s",
        "app.mcp.initialization-timeout=10s"
})
class CompositionMcpIntegrationTest {

    private static final String PREFIX = "mcp__composition__";

    @LocalServerPort
    private int port;

    @Autowired
    private McpClientService mcp;

    @Autowired
    private com.ilyalivingstone.aiadvent.day19.composition.CompositionAgentTools localPipeline;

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
    void handshakeListsRunPipelineAndAllCompositionToolsWithSchemas() {
        Map<String, Object> status = mcp.status();
        assertThat(status).containsEntry("state", "READY")
                .containsEntry("serverName", "composition")
                .containsEntry("transport", "http")
                .containsEntry("connected", true)
                .containsEntry("toolCount", 3);
        assertThat(status.get("url")).asString().endsWith("/mcp");
        @SuppressWarnings("unchecked")
        Map<String, Object> serverInfo = (Map<String, Object>) status.get("serverInfo");
        assertThat(serverInfo).containsEntry("name", "composition-tools-server")
                .containsEntry("version", "1.0.0");
        assertThat(serverInfo.get("protocolVersion")).asString().isNotBlank();
        assertThat(mcp.toolsView()).extracting(view -> view.get("name"))
                .containsExactly(
                        PREFIX + "search",
                        PREFIX + "summarize",
                        PREFIX + "saveToFile");
        assertThat(mcp.toolsView()).allSatisfy(view -> {
            assertThat(String.valueOf(view.get("description"))).isNotBlank();
            assertThat(view.get("inputSchema")).isInstanceOf(Map.class);
        });
        Map<String, Object> searchTool = mcp.toolsView().stream()
                .filter(view -> (PREFIX + "search").equals(view.get("name")))
                .findFirst().orElseThrow();
        @SuppressWarnings("unchecked")
        Map<String, Object> schema = (Map<String, Object>) searchTool.get("inputSchema");
        assertThat(schema).containsEntry("type", "object");
        assertThat(schema.get("required")).asList().containsExactly("query");
        assertThat(status.get("rejectedTools")).asList().isEmpty();

        // Модель видит MCP-инструменты рядом с локальными Day 6.
        assertThat(toolRegistry.definitions()).hasSize(11);
        assertThat(toolRegistry.definitions()).extracting(ToolDefinition::name)
                .contains("calculate", "current_time", "list_pipelines", "run_pipeline",
                        PREFIX + "search", PREFIX + "summarize", PREFIX + "saveToFile");
    }

    @Test
    void runPipelineHappyPathPassesActualDataAndWritesActualFile() throws Exception {
        Map<String, Object> result = runPipelineLocal(Map.of(
                "definitionId", "knowledge-report",
                "input", "MCP композиция инструментов"
        ));

        assertThat(result).containsEntry("ok", true).containsEntry("isError", false);
        Map<String, Object> run = structured(result);
        assertThat(run).containsEntry("status", "completed")
                .containsEntry("definitionId", "knowledge-report")
                .containsEntry("ok", true);
        @SuppressWarnings("unchecked")
        List<Map<String, Object>> steps = (List<Map<String, Object>>) run.get("steps");
        assertThat(steps).hasSize(3);
        assertThat(steps).extracting(step -> step.get("toolName"))
                .containsExactly("search", "summarize", "saveToFile");
        assertThat(steps).extracting(step -> step.get("status"))
                .containsExactly("completed", "completed", "completed");

        // Фактический output search ушёл на input summarize.
        @SuppressWarnings("unchecked")
        Map<String, Object> summarizeArguments = (Map<String, Object>) steps.get(1).get("arguments");
        assertThat(String.valueOf(summarizeArguments.get("text")))
                .contains("doc-mcp", "MCP: протокол инструментов", "JSON-RPC");
        // Фактическая сводка summarize ушла на input saveToFile.
        @SuppressWarnings("unchecked")
        Map<String, Object> saveArguments = (Map<String, Object>) steps.get(2).get("arguments");
        assertThat(String.valueOf(saveArguments.get("content")))
                .contains("summary", "sourceIds", "doc-mcp");

        @SuppressWarnings("unchecked")
        Map<String, Object> file = (Map<String, Object>) run.get("file");
        assertThat(file).containsKeys("filename", "path", "bytes", "sha256");
        Path path = Path.of(String.valueOf(file.get("path")));
        assertThat(path).exists();
        String content = Files.readString(path);
        assertThat(content).contains("summary", "sourceIds", "doc-mcp", "MCP");
        assertThat(((Number) file.get("bytes")).longValue()).isGreaterThan(0);
        assertThat(String.valueOf(file.get("sha256"))).hasSize(64);
        assertThat(run.get("summary")).asString().contains("источник");
    }

    @Test
    void naturalHappyPathQueriesCompleteAndNeverIncludeErrorDocument() throws Exception {
        List<String> naturalQueries = List.of(
                "Сделай отчёт для пользователя",
                "Обработай тему для отчёта",
                "подготовь сводку для меня",
                "MCP и композиция инструментов для живого сценария"
        );
        for (String query : naturalQueries) {
            Map<String, Object> result = runPipelineLocal(Map.of(
                    "definitionId", "knowledge-report",
                    "input", query
            ));
            assertThat(result).as("query: %s", query)
                    .containsEntry("ok", true).containsEntry("isError", false);
            Map<String, Object> run = structured(result);
            assertThat(run).as("query: %s", query)
                    .containsEntry("status", "completed").containsEntry("ok", true);
            @SuppressWarnings("unchecked")
            List<Map<String, Object>> steps = (List<Map<String, Object>>) run.get("steps");
            assertThat(steps).as("query: %s", query)
                    .extracting(step -> step.get("status"))
                    .containsExactly("completed", "completed", "completed");

            @SuppressWarnings("unchecked")
            Map<String, Object> searchOutput = (Map<String, Object>) steps.getFirst().get("output");
            assertThat(searchOutput.get("empty")).as("query: %s", query).isEqualTo(false);
            @SuppressWarnings("unchecked")
            List<Map<String, Object>> searchResults =
                    (List<Map<String, Object>>) searchOutput.get("results");
            assertThat(searchResults).as("query: %s", query)
                    .isNotEmpty()
                    .noneMatch(item -> "doc-error".equals(item.get("id")));

            @SuppressWarnings("unchecked")
            Map<String, Object> file = (Map<String, Object>) run.get("file");
            assertThat(file).as("query: %s", query).containsKeys("filename", "path");
            Path path = Path.of(String.valueOf(file.get("path")));
            assertThat(path).as("query: %s", query).exists();
            assertThat(Files.readString(path)).as("query: %s", query)
                    .doesNotContain("[[summarize-error]]")
                    .contains("summary", "sourceIds");
        }
    }

    @Test
    void emptySearchStopsBeforeSummarizeAndSaveToFile() throws Exception {
        long filesBefore = fileCount();
        Map<String, Object> result = runPipelineLocal(Map.of(
                "definitionId", "knowledge-report",
                "input", "запрос без единого совпадения 42"
        ));

        assertThat(result).containsEntry("ok", false).containsEntry("isError", true);
        Map<String, Object> run = structured(result);
        assertThat(run).containsEntry("status", "stopped_empty");
        assertThat(run.get("stopReason")).asString().contains("пустой результат");
        @SuppressWarnings("unchecked")
        List<Map<String, Object>> steps = (List<Map<String, Object>>) run.get("steps");
        assertThat(steps).hasSize(1);
        assertThat(steps.getFirst().get("toolName")).isEqualTo("search");
        assertThat(steps.getFirst().get("status")).isEqualTo("empty");
        assertThat(run.get("file")).isNull();
        assertThat(fileCount()).isEqualTo(filesBefore);

        // Сам search — успешный вызов с пустым результатом, а не isError.
        Map<String, Object> empty = mcp.call(PREFIX + "search",
                Map.of("query", "что угодно", "mode", "empty"));
        assertThat(empty).containsEntry("ok", true).containsEntry("isError", false);
        assertThat(structured(empty)).containsEntry("empty", true)
                .containsEntry("count", 0);
    }

    @Test
    void summarizeErrorStopsBeforeSaveToFileAndChainDoesNotInventResult() throws Exception {
        long filesBefore = fileCount();
        Map<String, Object> result = runPipelineLocal(Map.of(
                "definitionId", "knowledge-report",
                "input", "summarize-error"
        ));

        assertThat(result).containsEntry("ok", false).containsEntry("isError", true);
        Map<String, Object> run = structured(result);
        assertThat(run).containsEntry("status", "stopped_error");
        assertThat(run.get("stopReason")).asString()
                .contains("summarize").contains("isError=true")
                .contains("не замаскирована успехом");
        @SuppressWarnings("unchecked")
        List<Map<String, Object>> steps = (List<Map<String, Object>>) run.get("steps");
        assertThat(steps).hasSize(2);
        assertThat(steps).extracting(step -> step.get("toolName"))
                .containsExactly("search", "summarize");
        @SuppressWarnings("unchecked")
        Map<String, Object> searchOutput = (Map<String, Object>) steps.getFirst().get("output");
        @SuppressWarnings("unchecked")
        List<Map<String, Object>> searchResults =
                (List<Map<String, Object>>) searchOutput.get("results");
        assertThat(searchResults).extracting(item -> item.get("id")).contains("doc-error");
        assertThat(steps.get(1).get("status")).isEqualTo("error");
        assertThat(steps.get(1).get("isError")).isEqualTo(true);
        assertThat(run.get("file")).isNull();
        assertThat(fileCount()).isEqualTo(filesBefore);

        // Явный mode=negative через MCP включает doc-error, обычный mode — нет.
        Map<String, Object> negativeSearch = mcp.call(PREFIX + "search",
                Map.of("query", "MCP", "mode", "negative"));
        assertThat(negativeSearch).containsEntry("ok", true).containsEntry("isError", false);
        Map<String, Object> negativePayload = structured(negativeSearch);
        assertThat(negativePayload).containsEntry("negativeRequested", true);
        assertThat((List<?>) negativePayload.get("results")).anySatisfy(item -> {
            @SuppressWarnings("unchecked")
            Map<String, Object> searchItem = (Map<String, Object>) item;
            assertThat(searchItem.get("id")).isEqualTo("doc-error");
        });

        // Прямой forced error summarize: isError=true, но соединение остаётся READY.
        Map<String, Object> forced = mcp.call(PREFIX + "summarize",
                Map.of("text", "непустой текст", "mode", "error"));
        assertThat(forced).containsEntry("ok", false).containsEntry("isError", true);
        assertThat(mcp.state()).isEqualTo(McpClientService.State.READY);
    }

    @Test
    void schemaValidationAndUnsafeFilenameAreReportedAsToolErrors() {
        assertThat(runPipelineLocal(Map.of("input", "без id")))
                .containsEntry("ok", false).containsEntry("isError", true)
                .extractingByKey("error").asString().contains("definitionId");
        assertThat(mcp.call(PREFIX + "summarize", Map.of()))
                .containsEntry("ok", false).containsEntry("isError", true)
                .extractingByKey("error").asString().contains("text");
        assertThat(mcp.call(PREFIX + "search", Map.of("query", "x", "mode", "wrong")))
                .containsEntry("ok", false).containsEntry("isError", true)
                .extractingByKey("error").asString().contains("mode");
        assertThat(mcp.call(PREFIX + "saveToFile",
                Map.of("content", "data", "filename", "../escape.json")))
                .containsEntry("ok", false).containsEntry("isError", true)
                .extractingByKey("error").asString().contains("filename");
        assertThat(mcp.state()).isEqualTo(McpClientService.State.READY);
    }

    @Test
    void listPipelinesToolReturnsSavedDefinitionsWithOrderedSteps() {
        Map<String, Object> result = localPipeline.listPipelines();
        assertThat(result).containsEntry("ok", true).containsEntry("isError", false);
        Map<String, Object> payload = structured(result);
        assertThat(((Number) payload.get("count")).intValue()).isGreaterThanOrEqualTo(2);
        @SuppressWarnings("unchecked")
        List<Map<String, Object>> definitions = (List<Map<String, Object>>) payload.get("definitions");
        Map<String, Object> knowledge = definitions.stream()
                .filter(definition -> "knowledge-report".equals(definition.get("id")))
                .findFirst().orElseThrow();
        assertThat(knowledge.get("name")).isEqualTo("Отчёт по знаниям");
        @SuppressWarnings("unchecked")
        List<Map<String, Object>> steps = (List<Map<String, Object>>) knowledge.get("steps");
        assertThat(steps).extracting(step -> step.get("toolName"))
                .containsExactly("search", "summarize", "saveToFile");
        assertThat(knowledge.get("stepDescriptions")).asList().hasSize(3);
    }

    @Test
    void definitionsApiCreatesUpdatesAndRejectsVersionConflict() throws Exception {
        String id = "test-pipeline-" + UUID.randomUUID().toString().substring(0, 8);
        String createBody = jsonMapper.writeValueAsString(Map.of(
                "id", id,
                "name", "Тестовый пайплайн",
                "description", "создан интеграционным тестом",
                "steps", List.of(
                        Map.of("order", 1, "toolName", "search", "inputFrom", "input",
                                "onEmpty", "stop", "onError", "stop"),
                        Map.of("order", 2, "toolName", "summarize", "inputFrom", "previous",
                                "onEmpty", "stop", "onError", "stop"),
                        Map.of("order", 3, "toolName", "saveToFile", "inputFrom", "previous",
                                "onEmpty", "stop", "onError", "stop"))
        ));
        HttpResponse<String> created = post("/api/composition/definitions", createBody);
        assertThat(created.statusCode()).isEqualTo(HttpStatus.CREATED.value());
        JsonNode createdJson = jsonMapper.readTree(created.body());
        assertThat(createdJson.path("id").asString()).isEqualTo(id);
        assertThat(createdJson.path("version").asInt()).isEqualTo(1);
        assertThat(createdJson.path("steps")).hasSize(3);

        String updateBody = jsonMapper.writeValueAsString(Map.of(
                "id", id,
                "name", "Тестовый пайплайн v2",
                "description", "обновлён",
                "expectedVersion", 1,
                "steps", List.of(
                        Map.of("order", 1, "toolName", "search", "inputFrom", "input",
                                "onEmpty", "stop", "onError", "stop"),
                        Map.of("order", 2, "toolName", "summarize", "inputFrom", "previous",
                                "onEmpty", "stop", "onError", "stop"),
                        Map.of("order", 3, "toolName", "saveToFile", "inputFrom", "previous",
                                "onEmpty", "skip", "onError", "stop"))
        ));
        HttpResponse<String> updated = put("/api/composition/definitions/" + id, updateBody);
        assertThat(updated.statusCode()).isEqualTo(200);
        assertThat(jsonMapper.readTree(updated.body()).path("version").asInt()).isEqualTo(2);

        HttpResponse<String> conflict = put("/api/composition/definitions/" + id, updateBody);
        assertThat(conflict.statusCode()).isEqualTo(409);
        assertThat(jsonMapper.readTree(conflict.body()).path("code").asString())
                .isEqualTo("VERSION_CONFLICT");

        HttpResponse<String> list = getResponse("/api/composition/definitions");
        assertThat(list.statusCode()).isEqualTo(200);
        boolean found = false;
        for (JsonNode node : jsonMapper.readTree(list.body()).path("definitions")) {
            if (id.equals(node.path("id").asString())) {
                found = true;
                break;
            }
        }
        assertThat(found).as("созданное определение должно быть в списке").isTrue();
    }

    @Test
    void unknownToolNameInDefinitionBodyReturns400InvalidArguments() throws Exception {
        String createBody = """
                {"id":"bad-tool-http","name":"Плохой инструмент","steps":[
                  {"order":1,"toolName":"unknown","inputFrom":"input","onEmpty":"stop","onError":"stop"}]}
                """;
        HttpResponse<String> create = post("/api/composition/definitions", createBody);
        assertThat(create.statusCode()).isEqualTo(400);
        JsonNode createError = jsonMapper.readTree(create.body());
        assertThat(createError.path("code").asString()).isEqualTo("INVALID_ARGUMENTS");
        assertThat(createError.path("error").asString())
                .contains("toolName").contains("unknown");

        String updateBody = """
                {"id":"knowledge-report","name":"Плохое обновление","expectedVersion":1,"steps":[
                  {"order":1,"toolName":"unknown","inputFrom":"input","onEmpty":"stop","onError":"stop"}]}
                """;
        HttpResponse<String> update = put("/api/composition/definitions/knowledge-report", updateBody);
        assertThat(update.statusCode()).isEqualTo(400);
        JsonNode updateError = jsonMapper.readTree(update.body());
        assertThat(updateError.path("code").asString()).isEqualTo("INVALID_ARGUMENTS");
        assertThat(updateError.path("error").asString())
                .contains("toolName").contains("unknown");

        // Тело отклонено до контроллера: сохранённое определение не изменилось.
        JsonNode current = jsonMapper.readTree(get("/api/composition/definitions/knowledge-report"));
        assertThat(current.path("version").asInt()).isEqualTo(1);
        assertThat(current.path("name").asString()).isEqualTo("Отчёт по знаниям");
    }

    @Test
    void executeApiReturnsCurrentResultWithoutRunHistoryAndFilesApiServesFile() throws Exception {
        HttpResponse<String> executed = post("/api/composition/execute", """
                {"definitionId":"knowledge-report","input":"Spring Boot Java сессии"}
                """);
        assertThat(executed.statusCode()).isEqualTo(200);
        JsonNode run = jsonMapper.readTree(executed.body());
        assertThat(run.path("status").asString()).isEqualTo("completed");
        assertThat(run.path("ok").asBoolean()).isTrue();
        String filename = run.path("file").path("filename").asString();
        assertThat(filename).isNotBlank();

        HttpResponse<String> status = getResponse("/api/composition/status");
        JsonNode statusJson = jsonMapper.readTree(status.body());
        assertThat(statusJson.has("runs")).isFalse();
        assertThat(statusJson.path("definitions").asInt()).isGreaterThanOrEqualTo(2);

        HttpResponse<String> files = getResponse("/api/composition/files");
        assertThat(files.statusCode()).isEqualTo(200);
        JsonNode filesJson = jsonMapper.readTree(files.body());
        assertThat(filesJson.path("count").asInt()).isGreaterThanOrEqualTo(1);
        boolean fileFound = false;
        for (JsonNode node : filesJson.path("files")) {
            if (filename.equals(node.path("filename").asString())) {
                fileFound = true;
                break;
            }
        }
        assertThat(fileFound).as("файл saveToFile должен быть в списке").isTrue();

        HttpResponse<String> download = getResponse("/api/composition/files/" + filename);
        assertThat(download.statusCode()).isEqualTo(200);
        assertThat(download.body()).contains("summary", "sourceIds");
    }

    @Test
    void mcpDiagnosticsCallUsesRealClientAndServer() throws Exception {
        HttpResponse<String> response = post("/api/mcp-server/call", """
                {"tool":"search","arguments":{"query":"MCP"}}
                """);
        assertThat(response.statusCode()).isEqualTo(200);
        JsonNode json = jsonMapper.readTree(response.body());
        assertThat(json.path("ok").asBoolean()).isTrue();
        assertThat(json.path("via").asString()).isEqualTo("mcp-client");
        assertThat(json.path("tool").asString()).isEqualTo(PREFIX + "search");
        assertThat(json.path("server").asString()).isEqualTo("composition-tools-server");
        assertThat(json.path("structuredContent").path("count").asInt()).isGreaterThan(0);

        JsonNode tools = jsonMapper.readTree(get("/api/mcp-server/tools"));
        assertThat(tools.path("count").asInt()).isEqualTo(3);
        assertThat(tools.path("clientState").asString()).isEqualTo("READY");

        JsonNode status = jsonMapper.readTree(get("/api/mcp-server/status"));
        assertThat(status.path("client").path("state").asString()).isEqualTo("READY");
        assertThat(status.path("server").path("toolCount").asInt()).isEqualTo(3);
        assertThat(status.path("telemetry").path("calls").asLong()).isGreaterThan(0);
        assertThat(status.path("composition").path("definitions").asInt()).isGreaterThanOrEqualTo(2);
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
                .isEqualTo("composition-tools-server");
        assertThat(json.path("result").path("capabilities").path("tools").isObject()).isTrue();
    }

    @Test
    void modelRequestWithMixedToolsIsRedactedAndKeepsRunPipelineSchema() throws Exception {
        List<ToolDefinition> definitions = toolRegistry.definitions();
        assertThat(definitions).hasSize(11);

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
                .contains("run_pipeline")
                .contains("list_pipelines")
                .contains("calculate");
    }

    private Map<String, Object> runPipelineLocal(Map<String, Object> arguments) {
        return localPipeline.runPipeline(jsonMapper.valueToTree(arguments));
    }

    @SuppressWarnings("unchecked")
    private static Map<String, Object> structured(Map<String, Object> result) {
        Object structured = result.get("structuredContent");
        assertThat(structured).as("MCP tool должен вернуть structuredContent").isInstanceOf(Map.class);
        return (Map<String, Object>) structured;
    }

    private long fileCount() throws Exception {
        JsonNode files = jsonMapper.readTree(get("/api/composition/files"));
        return files.path("count").asLong();
    }

    private String get(String path) throws Exception {
        return getResponse(path).body();
    }

    private HttpResponse<String> getResponse(String path) throws Exception {
        HttpRequest request = HttpRequest.newBuilder(URI.create(baseUrl() + path))
                .timeout(Duration.ofSeconds(10))
                .GET()
                .build();
        return http.send(request, HttpResponse.BodyHandlers.ofString(StandardCharsets.UTF_8));
    }

    private HttpResponse<String> post(String path, String body) throws Exception {
        return post(path, body, false);
    }

    private HttpResponse<String> put(String path, String body) throws Exception {
        HttpRequest request = HttpRequest.newBuilder(URI.create(baseUrl() + path))
                .timeout(Duration.ofSeconds(10))
                .header("Content-Type", "application/json")
                .PUT(HttpRequest.BodyPublishers.ofString(body, StandardCharsets.UTF_8))
                .build();
        return http.send(request, HttpResponse.BodyHandlers.ofString(StandardCharsets.UTF_8));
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
