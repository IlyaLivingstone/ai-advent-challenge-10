package com.ilyalivingstone.aiadvent.day16;

import static org.assertj.core.api.Assertions.assertThat;

import com.ilyalivingstone.aiadvent.day16.mcp.McpClientService;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;

/**
 * Недоступный MCP-сервер не роняет приложение: состояние FAILED, MCP-инструментов
 * нет, локальные инструменты Day 6 остаются доступны модели.
 */
@SpringBootTest(properties = {
        "app.agent.storage-dir=target/test-day16-unavailable-sessions",
        "app.memory.dir=target/test-day16-unavailable-memory",
        "app.invariants.dir=target/test-day16-unavailable-invariants",
        "app.profile.dir=target/test-day16-unavailable-profiles",
        "app.model-log.file=target/test-day16-unavailable-model-requests.jsonl",
        "app.mcp.enabled=true",
        "app.mcp.auto-connect=true",
        "app.mcp.command=definitely-not-a-real-mcp-binary",
        "app.mcp.prepare-directory=target/test-day16-mcp-demo",
        "app.mcp.seed-files=false",
        "app.mcp.reconnect-attempts=1",
        "app.mcp.reconnect-delay=1ms",
        "app.mcp.request-timeout=2s",
        "app.mcp.initialization-timeout=2s"
})
class McpUnavailableStartupTest {

    @Autowired
    private McpClientService mcp;

    @Autowired
    private AgentService agentService;

    @Test
    void appStartsWithFailedMcpAndLocalToolsOnly() {
        assertThat(mcp.state()).isEqualTo(McpClientService.State.FAILED);
        assertThat(agentService.tools()).hasSize(6).noneMatch(ToolDefinition::mcp);
        Map<String, Object> status = mcp.status();
        assertThat(status).containsEntry("connected", false)
                .containsEntry("toolCount", 0);
        assertThat(status.get("lastError")).asString().contains("попытка 1/1");
    }
}
