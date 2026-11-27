package com.ilyalivingstone.aiadvent.day20.mcp;

import com.ilyalivingstone.aiadvent.day20.ToolDefinition;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import org.springframework.stereotype.Component;

/**
 * Каталог MCP-инструментов, зарегистрированных в ToolRegistry.
 * Обновляется при подключении/переподключении и очищается при shutdown.
 */
@Component
public class McpToolCatalog {

    private volatile List<McpToolBinding> bindings = List.of();
    private volatile List<McpToolMapping.RejectedMcpTool> rejected = List.of();
    private volatile Map<String, McpToolBinding> byName = Map.of();
    private volatile String serverName = "";

    public synchronized void update(String serverName, McpToolMapping mapping) {
        this.serverName = serverName == null ? "" : serverName;
        this.bindings = List.copyOf(mapping.tools());
        this.rejected = List.copyOf(mapping.rejected());
        Map<String, McpToolBinding> index = new LinkedHashMap<>();
        for (McpToolBinding binding : this.bindings) {
            index.put(binding.namespacedName(), binding);
        }
        this.byName = Map.copyOf(index);
    }

    public synchronized void clear() {
        this.bindings = List.of();
        this.rejected = List.of();
        this.byName = Map.of();
    }

    public List<McpToolBinding> bindings() {
        return bindings;
    }

    public List<McpToolMapping.RejectedMcpTool> rejected() {
        return rejected;
    }

    public String serverName() {
        return serverName;
    }

    public boolean has(String namespacedName) {
        return byName.containsKey(namespacedName);
    }

    public Optional<McpToolBinding> find(String namespacedName) {
        return Optional.ofNullable(byName.get(namespacedName));
    }

    public List<ToolDefinition> definitions() {
        return bindings.stream().map(McpToolBinding::definition).toList();
    }

    public List<Map<String, Object>> views() {
        return bindings.stream().map(binding -> {
            Map<String, Object> view = new LinkedHashMap<>();
            view.put("name", binding.namespacedName());
            view.put("server", binding.serverName());
            view.put("remoteName", binding.remoteName());
            view.put("description", binding.definition().description());
            view.put("inputSchema", binding.inputSchema());
            return view;
        }).toList();
    }

    public List<Map<String, String>> rejectedViews() {
        return rejected.stream()
                .map(tool -> Map.of("name", tool.name(), "reason", tool.reason()))
                .toList();
    }
}
