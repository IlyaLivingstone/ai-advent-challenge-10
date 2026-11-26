package com.ilyalivingstone.aiadvent.day19.mcp;

/** Результат маппинга tools/list: принятые инструменты и отклонённые с причиной. */
public record McpToolMapping(java.util.List<McpToolBinding> tools,
                             java.util.List<RejectedMcpTool> rejected) {

    public record RejectedMcpTool(String name, String reason) {
    }
}
