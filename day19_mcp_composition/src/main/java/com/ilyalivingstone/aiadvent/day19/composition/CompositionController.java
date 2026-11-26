package com.ilyalivingstone.aiadvent.day19.composition;

import com.ilyalivingstone.aiadvent.day19.mcp.McpClientService;
import com.ilyalivingstone.aiadvent.day19.mcp.server.CompositionMcpServer;
import java.nio.charset.StandardCharsets;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.springframework.http.ContentDisposition;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/**
 * REST API Day 19: определения пайплайнов (list/get/create/update с версией),
 * выполнение run_pipeline через настоящий MCP-клиент, статус инструментов и
 * файлы saveToFile. Execute возвращает текущий результат и не сохраняет
 * историю запусков.
 */
@RestController
@RequestMapping("/api/composition")
public class CompositionController {

    private final PipelineDefinitionStore definitions;
    private final PipelineOrchestrator orchestrator;
    private final McpClientService mcp;
    private final CompositionFileStore files;
    private final CompositionMcpServer server;

    public CompositionController(PipelineDefinitionStore definitions,
                                 PipelineOrchestrator orchestrator,
                                 McpClientService mcp,
                                 CompositionFileStore files,
                                 CompositionMcpServer server) {
        this.definitions = definitions;
        this.orchestrator = orchestrator;
        this.mcp = mcp;
        this.files = files;
        this.server = server;
    }

    @GetMapping("/definitions")
    public Map<String, Object> listDefinitions() {
        Map<String, Object> view = new LinkedHashMap<>();
        view.put("count", definitions.count());
        view.put("definitions", definitions.views());
        view.put("file", definitions.file().toString());
        return view;
    }

    @GetMapping("/definitions/{id}")
    public Map<String, Object> getDefinition(@PathVariable String id) {
        return PipelineDefinitionStore.view(definitions.find(id));
    }

    @PostMapping("/definitions")
    public ResponseEntity<Map<String, Object>> createDefinition(
            @RequestBody PipelineDefinitionStore.PipelineDefinitionRequest request) {
        PipelineDefinition created = definitions.create(request);
        return ResponseEntity.status(201).body(PipelineDefinitionStore.view(created));
    }

    @PutMapping("/definitions/{id}")
    public Map<String, Object> updateDefinition(@PathVariable String id,
                                                @RequestBody PipelineDefinitionStore.PipelineDefinitionRequest request) {
        return PipelineDefinitionStore.view(definitions.update(id, request));
    }

    @DeleteMapping("/definitions/{id}")
    public Map<String, Object> deleteDefinition(@PathVariable String id) {
        PipelineDefinition deleted = definitions.delete(id);
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("status", "deleted");
        body.put("definition", PipelineDefinitionStore.view(deleted));
        return body;
    }

    @PostMapping("/execute")
    public PipelineRunResult execute(@RequestBody ExecuteRequest request) {
        if (request == null || request.definitionId() == null || request.definitionId().isBlank()) {
            throw new PipelineValidationException("definitionId обязателен");
        }
        return orchestrator.execute(request.definitionId(),
                request.input() == null ? "" : request.input());
    }

    @GetMapping("/status")
    public Map<String, Object> status() {
        Map<String, Object> view = new LinkedHashMap<>();
        view.put("service", "day19-mcp-composition");
        view.put("definitions", definitions.count());
        view.put("definitionIds", definitions.list().stream().map(PipelineDefinition::id).toList());
        view.put("files", files.count());
        view.put("filesDir", files.directoryPath());
        view.put("definitionsFile", definitions.file().toString());
        view.put("mcp", mcp.status());
        Map<String, Object> serverView = new LinkedHashMap<>();
        serverView.put("name", server.name());
        serverView.put("version", server.version());
        serverView.put("endpoint", server.endpoint());
        serverView.put("tools", server.tools().size());
        serverView.put("protocolVersions", server.protocolVersions());
        view.put("mcpServer", serverView);
        return view;
    }

    @GetMapping("/tools")
    public Map<String, Object> tools() {
        Map<String, Object> view = new LinkedHashMap<>();
        view.put("state", mcp.state().name());
        view.put("serverName", mcp.status().get("serverName"));
        view.put("count", mcp.toolsView().size());
        view.put("tools", mcp.toolsView());
        view.put("rejectedTools", mcp.status().get("rejectedTools"));
        view.put("serverTools", server.tools().stream().map(tool -> toolMap(tool.name(),
                tool.description(), tool.inputSchema())).toList());
        return view;
    }

    @GetMapping("/files")
    public Map<String, Object> files() {
        Map<String, Object> view = new LinkedHashMap<>();
        view.put("directory", files.directoryPath());
        view.put("count", files.count());
        view.put("files", files.list());
        return view;
    }

    @GetMapping("/files/{filename}")
    public ResponseEntity<byte[]> file(@PathVariable String filename) {
        String content = files.read(filename);
        HttpHeaders headers = new HttpHeaders();
        headers.setContentType(filename.endsWith(".json")
                ? MediaType.APPLICATION_JSON : MediaType.TEXT_PLAIN);
        headers.setContentDisposition(ContentDisposition.attachment().filename(filename,
                StandardCharsets.UTF_8).build());
        return ResponseEntity.ok().headers(headers).body(content.getBytes(StandardCharsets.UTF_8));
    }

    @GetMapping("/health")
    public Map<String, Object> health() {
        Map<String, Object> view = new LinkedHashMap<>();
        view.put("service", "day19-mcp-composition");
        view.put("status", "ok");
        view.put("mcpState", mcp.state().name());
        view.put("definitions", definitions.count());
        view.put("files", files.count());
        return view;
    }

    private static Map<String, Object> toolMap(String name, String description, Map<String, Object> schema) {
        Map<String, Object> view = new LinkedHashMap<>();
        view.put("name", name);
        view.put("description", description);
        view.put("inputSchema", schema);
        view.put("required", schema == null ? List.of() : schema.getOrDefault("required", List.of()));
        return view;
    }

    public record ExecuteRequest(String definitionId, String input) {
    }
}
