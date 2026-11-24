package com.ilyalivingstone.aiadvent.day17.api;

import com.ilyalivingstone.aiadvent.day17.crm.CrmService;
import com.ilyalivingstone.aiadvent.day17.mcp.McpClientService;
import com.ilyalivingstone.aiadvent.day17.mcp.server.CrmMcpServer;
import java.util.LinkedHashMap;
import java.util.Map;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/api")
public class HealthController {

    private final McpClientService mcp;
    private final CrmMcpServer mcpServer;
    private final CrmService crm;

    public HealthController(McpClientService mcp, CrmMcpServer mcpServer, CrmService crm) {
        this.mcp = mcp;
        this.mcpServer = mcpServer;
        this.crm = crm;
    }

    @GetMapping("/health")
    public Map<String, Object> health() {
        Map<String, Object> view = new LinkedHashMap<>();
        view.put("service", "day17-mcp-server");
        view.put("status", "ok");
        view.put("mcpState", mcp.state().name());
        view.put("mcpTools", mcp.toolsView().size());
        Map<String, Object> server = new LinkedHashMap<>();
        server.put("name", mcpServer.name());
        server.put("version", mcpServer.version());
        server.put("endpoint", mcpServer.endpoint());
        server.put("tools", mcpServer.tools().size());
        server.put("protocolVersions", mcpServer.protocolVersions());
        view.put("mcpServer", server);
        Map<String, Object> crmSummary = crm.summary();
        view.put("crm", Map.of(
                "customers", crmSummary.get("customers"),
                "tickets", crmSummary.get("tickets")));
        return view;
    }
}
