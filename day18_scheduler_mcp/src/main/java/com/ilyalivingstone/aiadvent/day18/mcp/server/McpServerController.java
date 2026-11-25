package com.ilyalivingstone.aiadvent.day18.mcp.server;

import com.ilyalivingstone.aiadvent.day18.mcp.McpClientService;
import com.ilyalivingstone.aiadvent.day18.mcp.McpEndpointResolver;
import com.ilyalivingstone.aiadvent.day18.mcp.McpSchemaMapper;
import com.ilyalivingstone.aiadvent.day18.mcp.McpServerProperties;
import com.ilyalivingstone.aiadvent.day18.mcp.McpToolCallException;
import com.ilyalivingstone.aiadvent.day18.mcp.McpUnavailableException;
import com.ilyalivingstone.aiadvent.day18.scheduler.SchedulerDataApiClient;
import com.ilyalivingstone.aiadvent.day18.scheduler.SchedulerDataService;
import io.modelcontextprotocol.spec.McpSchema;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/**
 * Диагностический API собственного MCP-сервера Day 18.
 *
 * <p>Показывает состояние сервера и зарегистрированных инструментов, а вызов
 * {@code /call} идёт через настоящий MCP-клиент (initialize, tools/call), а не
 * напрямую в mock API. Это не UI-обход: при вызове работают транспорт,
 * MCP-сервер и execute инструмента, который выполняет реальный HTTP-запрос.</p>
 */
@RestController
@RequestMapping("/api/mcp-server")
public class McpServerController {

    private final SchedulerMcpServer server;
    private final McpClientService client;
    private final McpServerTelemetry telemetry;
    private final SchedulerDataService dataService;
    private final SchedulerDataApiClient dataClient;
    private final McpEndpointResolver endpointResolver;
    private final McpServerProperties clientProperties;

    public McpServerController(SchedulerMcpServer server,
                               McpClientService client,
                               McpServerTelemetry telemetry,
                               SchedulerDataService dataService,
                               SchedulerDataApiClient dataClient,
                               McpEndpointResolver endpointResolver,
                               McpServerProperties clientProperties) {
        this.server = server;
        this.client = client;
        this.telemetry = telemetry;
        this.dataService = dataService;
        this.dataClient = dataClient;
        this.endpointResolver = endpointResolver;
        this.clientProperties = clientProperties;
    }

    @GetMapping("/status")
    public Map<String, Object> status() {
        Map<String, Object> view = new LinkedHashMap<>();
        view.put("server", serverView());
        view.put("client", clientSummary());
        view.put("telemetry", telemetry.snapshot());
        view.put("data", dataService.stats());
        Map<String, Object> endpoints = new LinkedHashMap<>();
        endpoints.put("mcp", endpointResolver.selfUrl());
        endpoints.put("schedulerDataBaseUrl", dataClient.baseUrl());
        view.put("endpoints", endpoints);
        return view;
    }

    @GetMapping("/tools")
    public Map<String, Object> tools() {
        Map<String, Object> clientStatus = client.status();
        Map<String, Object> view = new LinkedHashMap<>();
        view.put("server", server.name());
        view.put("endpoint", endpointResolver.selfUrl());
        view.put("count", server.tools().size());
        view.put("tools", toolViews());
        view.put("clientState", clientStatus.get("state"));
        view.put("clientTools", clientStatus.get("tools"));
        view.put("rejectedTools", clientStatus.get("rejectedTools"));
        return view;
    }

    @PostMapping("/call")
    public ResponseEntity<Map<String, Object>> call(@RequestBody(required = false) CallRequest request) {
        if (request == null || request.tool() == null || request.tool().isBlank()) {
            return ResponseEntity.badRequest().body(error("Поле tool обязательно", "INVALID_ARGUMENTS", null));
        }
        String namespaced = request.tool().strip().startsWith(McpSchemaMapper.PREFIX + McpSchemaMapper.SEPARATOR)
                ? request.tool().strip()
                : McpSchemaMapper.namespace(clientProperties.effectiveServerName(), request.tool().strip());
        try {
            Map<String, Object> result = client.call(namespaced,
                    request.arguments() == null ? Map.of() : request.arguments());
            Map<String, Object> body = new LinkedHashMap<>(result);
            body.put("via", "mcp-client");
            body.put("tool", namespaced);
            body.put("transport", "streamable-http");
            body.put("server", server.name());
            return ResponseEntity.ok(body);
        } catch (McpUnavailableException error) {
            Map<String, Object> body = error(error.getMessage(), "MCP_UNAVAILABLE", namespaced);
            body.put("state", client.state().name());
            return ResponseEntity.status(503).body(body);
        } catch (McpToolCallException error) {
            return ResponseEntity.status(502).body(error(error.getMessage(), "MCP_CALL_FAILED", namespaced));
        } catch (RuntimeException error) {
            return ResponseEntity.status(500).body(error(String.valueOf(error.getMessage()),
                    "MCP_CALL_ERROR", namespaced));
        }
    }

    private Map<String, Object> serverView() {
        Map<String, Object> view = new LinkedHashMap<>();
        view.put("name", server.name());
        view.put("version", server.version());
        view.put("endpoint", server.endpoint());
        view.put("url", endpointResolver.selfUrl());
        view.put("transport", "streamable-http");
        view.put("protocolVersions", server.protocolVersions());
        view.put("instructions", server.instructions());
        view.put("toolCount", server.tools().size());
        view.put("tools", toolViews());
        return view;
    }

    private List<Map<String, Object>> toolViews() {
        return server.tools().stream().map(this::toolView).toList();
    }

    private Map<String, Object> toolView(McpSchema.Tool tool) {
        Map<String, Object> view = new LinkedHashMap<>();
        view.put("name", tool.name());
        view.put("description", tool.description());
        view.put("inputSchema", tool.inputSchema());
        Object required = tool.inputSchema() == null ? null : tool.inputSchema().get("required");
        view.put("required", required == null ? List.of() : required);
        return view;
    }

    private Map<String, Object> clientSummary() {
        Map<String, Object> status = client.status();
        Map<String, Object> view = new LinkedHashMap<>();
        view.put("state", status.get("state"));
        view.put("connected", status.get("connected"));
        view.put("serverName", status.get("serverName"));
        view.put("transport", status.get("transport"));
        view.put("url", status.get("url"));
        view.put("serverInfo", status.get("serverInfo"));
        view.put("toolCount", status.get("toolCount"));
        view.put("calls", status.get("calls"));
        view.put("toolErrors", status.get("toolErrors"));
        view.put("transportFailures", status.get("transportFailures"));
        view.put("connects", status.get("connects"));
        view.put("connectedAt", status.get("connectedAt"));
        view.put("lastError", status.get("lastError"));
        return view;
    }

    private static Map<String, Object> error(String message, String code, String tool) {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("ok", false);
        body.put("isError", true);
        body.put("error", message);
        body.put("code", code);
        if (tool != null) {
            body.put("tool", tool);
        }
        return body;
    }

    public record CallRequest(String tool, Map<String, Object> arguments) {
    }
}
