package com.ilyalivingstone.aiadvent.day18.api;

import com.ilyalivingstone.aiadvent.day18.mcp.McpClientService;
import com.ilyalivingstone.aiadvent.day18.mcp.server.SchedulerMcpServer;
import com.ilyalivingstone.aiadvent.day18.scheduler.RunStore;
import com.ilyalivingstone.aiadvent.day18.scheduler.SchedulerService;
import com.ilyalivingstone.aiadvent.day18.scheduler.SummaryStore;
import java.util.LinkedHashMap;
import java.util.Map;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/api")
public class HealthController {

    private final McpClientService mcp;
    private final SchedulerMcpServer mcpServer;
    private final SchedulerService scheduler;
    private final RunStore runStore;
    private final SummaryStore summaryStore;

    public HealthController(McpClientService mcp, SchedulerMcpServer mcpServer,
                            SchedulerService scheduler, RunStore runStore,
                            SummaryStore summaryStore) {
        this.mcp = mcp;
        this.mcpServer = mcpServer;
        this.scheduler = scheduler;
        this.runStore = runStore;
        this.summaryStore = summaryStore;
    }

    @GetMapping("/health")
    public Map<String, Object> health() {
        Map<String, Object> view = new LinkedHashMap<>();
        view.put("service", "day18-scheduler-mcp");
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
        view.put("scheduler", scheduler.status());
        Map<String, Object> runs = new LinkedHashMap<>(runStore.stats());
        runs.put("reports", summaryStore.all().size());
        view.put("runs", runs);
        return view;
    }
}
