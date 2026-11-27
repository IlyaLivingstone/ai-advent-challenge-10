package com.ilyalivingstone.aiadvent.day20.orchestration.mcp;

import com.ilyalivingstone.aiadvent.day20.ToolDefinition;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.TreeMap;
import org.springframework.stereotype.Component;

/**
 * Единый каталог инструментов всех MCP-серверов — единственный источник
 * {@code tools[]} для модели и {@code GET /api/orchestration/tools}.
 *
 * <p>Обновляется по серверу ({@link #put}, {@link #remove}): ошибка или
 * shutdown одного сервера снимает только его инструменты, остальные не
 * перестраиваются. Дубликат {@code remoteTool} на разных серверах — штатная
 * коллизия, разрешаемая namespace'ом.</p>
 */
@Component("orchestrationToolCatalog")
public class OrchestratedToolCatalog {

    private final Map<String, ServerEntry> byServer = new LinkedHashMap<>();
    private volatile Snapshot snapshot = Snapshot.EMPTY;

    /** Атомарно заменяет набор инструментов одного сервера. */
    public synchronized void put(String serverName, McpToolMapping mapping) {
        byServer.put(serverName, new ServerEntry(mapping == null ? McpToolMapping.empty() : mapping));
        rebuild();
    }

    /** Снимает инструменты одного сервера (FAILED/CLOSED/DISABLED). */
    public synchronized void remove(String serverName) {
        if (byServer.remove(serverName) != null) {
            rebuild();
        }
    }

    public synchronized void clear() {
        byServer.clear();
        rebuild();
    }

    public List<McpToolBinding> bindings() {
        return snapshot.bindings();
    }

    public List<ToolDefinition> definitions() {
        return snapshot.definitions();
    }

    public List<Map<String, Object>> views() {
        return snapshot.views();
    }

    public Optional<McpToolBinding> find(String namespacedName) {
        return Optional.ofNullable(snapshot.byName().get(namespacedName));
    }

    public boolean contains(String namespacedName) {
        return snapshot.byName().containsKey(namespacedName);
    }

    public int toolCount() {
        return snapshot.bindings().size();
    }

    public synchronized int toolCount(String serverName) {
        ServerEntry entry = byServer.get(serverName);
        return entry == null ? 0 : entry.mapping().tools().size();
    }

    public synchronized List<String> servers() {
        return orderedServerNames();
    }

    public List<McpToolBinding> bindings(String serverName) {
        List<McpToolBinding> result = new ArrayList<>();
        for (McpToolBinding binding : snapshot.bindings()) {
            if (binding.serverName().equals(serverName)) {
                result.add(binding);
            }
        }
        return List.copyOf(result);
    }

    public List<Map<String, Object>> collisions() {
        return snapshot.collisions();
    }

    public List<Map<String, Object>> rejectedViews() {
        return snapshot.rejected();
    }

    private List<String> orderedServerNames() {
        List<String> names = new ArrayList<>(byServer.keySet());
        names.sort(java.util.Comparator
                .comparingInt(OrchestratedToolCatalog::serverOrder)
                .thenComparing(java.util.Comparator.naturalOrder()));
        return List.copyOf(names);
    }

    private static int serverOrder(String serverName) {
        return switch (serverName == null ? "" : serverName) {
            case "projects" -> 0;
            case "crm" -> 1;
            case "filesystem" -> 2;
            default -> 3;
        };
    }

    private void rebuild() {
        List<McpToolBinding> bindings = new ArrayList<>();
        List<McpToolMapping.RejectedMcpTool> rejected = new ArrayList<>();
        for (String serverName : orderedServerNames()) {
            ServerEntry entry = byServer.get(serverName);
            if (entry == null) {
                continue;
            }
            bindings.addAll(entry.mapping().tools());
            rejected.addAll(entry.mapping().rejected());
        }
        Map<String, McpToolBinding> byName = new LinkedHashMap<>();
        for (McpToolBinding binding : bindings) {
            byName.put(binding.namespacedName(), binding);
        }
        List<ToolDefinition> definitions = bindings.stream().map(McpToolBinding::definition).toList();
        List<Map<String, Object>> views = bindings.stream().map(OrchestratedToolCatalog::view).toList();
        List<Map<String, Object>> rejectedViews = rejected.stream().map(tool -> {
            Map<String, Object> view = new LinkedHashMap<>();
            view.put("server", tool.server());
            view.put("name", tool.name());
            view.put("reason", tool.reason());
            return view;
        }).toList();
        snapshot = new Snapshot(List.copyOf(bindings), List.copyOf(definitions), List.copyOf(views),
                Map.copyOf(byName), collisionsOf(bindings), rejectedViews);
    }

    private static List<Map<String, Object>> collisionsOf(List<McpToolBinding> bindings) {        Map<String, Set<String>> serversByRemote = new TreeMap<>();
        Map<String, List<String>> namesByRemote = new TreeMap<>();
        for (McpToolBinding binding : bindings) {
            serversByRemote.computeIfAbsent(binding.remoteName(), key -> new LinkedHashSet<>())
                    .add(binding.serverName());
            namesByRemote.computeIfAbsent(binding.remoteName(), key -> new ArrayList<>())
                    .add(binding.namespacedName());
        }
        List<Map<String, Object>> collisions = new ArrayList<>();
        for (Map.Entry<String, Set<String>> entry : serversByRemote.entrySet()) {
            if (entry.getValue().size() > 1) {
                Map<String, Object> view = new LinkedHashMap<>();
                view.put("remoteName", entry.getKey());
                view.put("servers", List.copyOf(entry.getValue()));
                view.put("names", List.copyOf(namesByRemote.get(entry.getKey())));
                collisions.add(view);
            }
        }
        return List.copyOf(collisions);
    }

    private static Map<String, Object> view(McpToolBinding binding) {
        Map<String, Object> view = new LinkedHashMap<>();
        view.put("name", binding.namespacedName());
        view.put("server", binding.serverName());
        view.put("remoteName", binding.remoteName());
        view.put("description", binding.definition().description());
        view.put("inputSchema", binding.inputSchema());
        view.put("origin", binding.definition().origin());
        return view;
    }

    private record ServerEntry(McpToolMapping mapping) {
    }

    private record Snapshot(List<McpToolBinding> bindings,
                            List<ToolDefinition> definitions,
                            List<Map<String, Object>> views,
                            Map<String, McpToolBinding> byName,
                            List<Map<String, Object>> collisions,
                            List<Map<String, Object>> rejected) {

        private static final Snapshot EMPTY = new Snapshot(List.of(), List.of(), List.of(),
                Map.of(), List.of(), List.of());
    }
}
