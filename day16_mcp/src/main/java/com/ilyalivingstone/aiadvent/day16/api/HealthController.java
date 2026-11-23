package com.ilyalivingstone.aiadvent.day16.api;

import com.ilyalivingstone.aiadvent.day16.mcp.McpClientService;
import java.util.LinkedHashMap;
import java.util.Map;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/api")
public class HealthController {

    private final McpClientService mcp;

    public HealthController(McpClientService mcp) {
        this.mcp = mcp;
    }

    @GetMapping("/health")
    public Map<String, Object> health() {
        Map<String, Object> view = new LinkedHashMap<>();
        view.put("service", "day16-mcp");
        view.put("status", "ok");
        view.put("mcpState", mcp.state().name());
        view.put("mcpTools", mcp.toolsView().size());
        return view;
    }
}
