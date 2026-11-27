package com.ilyalivingstone.aiadvent.day20.api;

import com.ilyalivingstone.aiadvent.day20.composition.CompositionFileStore;
import com.ilyalivingstone.aiadvent.day20.composition.PipelineDefinitionStore;
import com.ilyalivingstone.aiadvent.day20.mcp.McpClientService;
import com.ilyalivingstone.aiadvent.day20.mcp.server.CompositionMcpServer;
import java.util.LinkedHashMap;
import java.util.Map;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/** Сводное состояние приложения Day 20: MCP-клиент, собственный MCP-сервер, определения и файлы. */
@RestController
@RequestMapping("/api")
public class HealthController {

    private final McpClientService mcp;
    private final CompositionMcpServer mcpServer;
    private final PipelineDefinitionStore definitions;
    private final CompositionFileStore files;

    public HealthController(McpClientService mcp, CompositionMcpServer mcpServer,
                            PipelineDefinitionStore definitions, CompositionFileStore files) {
        this.mcp = mcp;
        this.mcpServer = mcpServer;
        this.definitions = definitions;
        this.files = files;
    }

    @GetMapping("/health")
    public Map<String, Object> health() {
        Map<String, Object> view = new LinkedHashMap<>();
        view.put("service", "day20-mcp-composition");
        view.put("status", "ok");
        view.put("port", 8098);
        view.put("mcpState", mcp.state().name());
        view.put("mcpTools", mcp.toolsView().size());
        Map<String, Object> server = new LinkedHashMap<>();
        server.put("name", mcpServer.name());
        server.put("version", mcpServer.version());
        server.put("endpoint", mcpServer.endpoint());
        server.put("tools", mcpServer.tools().size());
        server.put("protocolVersions", mcpServer.protocolVersions());
        view.put("mcpServer", server);
        Map<String, Object> composition = new LinkedHashMap<>();
        composition.put("definitions", definitions.count());
        composition.put("definitionIds", definitions.list().stream()
                .map(definition -> definition.id()).toList());
        composition.put("files", files.count());
        composition.put("filesDir", files.directoryPath());
        composition.put("definitionsFile", definitions.file().toString());
        view.put("composition", composition);
        return view;
    }
}
