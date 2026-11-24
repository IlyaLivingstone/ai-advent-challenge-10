package com.ilyalivingstone.aiadvent.day17;

import static org.assertj.core.api.Assertions.assertThat;

import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.ilyalivingstone.aiadvent.day17.mcp.McpClientService;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.test.web.servlet.MockMvc;

/**
 * Недоступный MCP-сервер не роняет приложение: состояние FAILED, MCP-инструментов
 * нет, локальные инструменты Day 6 остаются доступны модели.
 */
@SpringBootTest(properties = {
        "app.agent.storage-dir=target/test-day17-unavailable-sessions",
        "app.memory.dir=target/test-day17-unavailable-memory",
        "app.invariants.dir=target/test-day17-unavailable-invariants",
        "app.profile.dir=target/test-day17-unavailable-profiles",
        "app.model-log.file=target/test-day17-unavailable-model-requests.jsonl",
        "app.mcp.enabled=true",
        "app.mcp.auto-connect=true",
        "app.mcp.transport=http",
        "app.mcp.url=http://127.0.0.1:1/mcp",
        "app.mcp.reconnect-attempts=1",
        "app.mcp.reconnect-delay=1ms",
        "app.mcp.request-timeout=2s",
        "app.mcp.initialization-timeout=2s"
})
@AutoConfigureMockMvc
class McpUnavailableStartupTest {

    @Autowired
    private McpClientService mcp;

    @Autowired
    private AgentService agentService;

    @Autowired
    private MockMvc mockMvc;

    @Test
    void appStartsWithFailedMcpAndLocalToolsOnly() {
        assertThat(mcp.state()).isEqualTo(McpClientService.State.FAILED);
        assertThat(agentService.tools()).hasSize(6).noneMatch(ToolDefinition::mcp);
        Map<String, Object> status = mcp.status();
        assertThat(status).containsEntry("connected", false)
                .containsEntry("toolCount", 0);
        assertThat(status.get("lastError")).asString().contains("попытка 1/1");
    }

    @Test
    void ownMcpServerStaysAvailableWhileClientIsFailed() throws Exception {
        mockMvc.perform(get("/api/mcp-server/status"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.server.name").value("crm-mock-server"))
                .andExpect(jsonPath("$.server.toolCount").value(5))
                .andExpect(jsonPath("$.client.state").value("FAILED"))
                .andExpect(jsonPath("$.client.connected").value(false))
                .andExpect(jsonPath("$.client.lastError").isNotEmpty());
        mockMvc.perform(get("/api/health"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.mcpState").value("FAILED"))
                .andExpect(jsonPath("$.mcpTools").value(0))
                .andExpect(jsonPath("$.mcpServer.tools").value(5));
    }
}
