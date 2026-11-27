package com.ilyalivingstone.aiadvent.day20.orchestration.mcp;

import java.util.List;

/** Результат маппинга tools/list: принятые инструменты и отклонённые с причиной. */
public record McpToolMapping(List<McpToolBinding> tools, List<RejectedMcpTool> rejected) {

    public McpToolMapping {
        tools = tools == null ? List.of() : List.copyOf(tools);
        rejected = rejected == null ? List.of() : List.copyOf(rejected);
    }

    public static McpToolMapping empty() {
        return new McpToolMapping(List.of(), List.of());
    }

    public record RejectedMcpTool(String server, String name, String reason) {
    }
}
