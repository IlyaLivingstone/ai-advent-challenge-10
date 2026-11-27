package com.ilyalivingstone.aiadvent.day20;

import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import org.junit.jupiter.api.MethodOrderer;
import org.junit.jupiter.api.Order;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.TestMethodOrder;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.test.web.servlet.MockMvc;

/** Health/status API MCP: состояние и tools/list доступны без подключения к серверу. */
@SpringBootTest(properties = {
        "app.agent.storage-dir=target/test-day20-mcp-controller-sessions",
        "app.memory.dir=target/test-day20-mcp-controller-memory",
        "app.invariants.dir=target/test-day20-mcp-controller-invariants",
        "app.profile.dir=target/test-day20-mcp-controller-profiles",
        "app.model-log.file=target/test-day20-mcp-controller-model-requests.jsonl",
        "app.mcp.auto-connect=false"
})
@AutoConfigureMockMvc
@TestMethodOrder(MethodOrderer.OrderAnnotation.class)
class McpControllerTest {

    @Autowired
    private MockMvc mockMvc;

    @Test
    @Order(1)
    void healthExposesMcpState() throws Exception {
        mockMvc.perform(get("/api/health"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.service").value("day20-mcp-composition"))
                .andExpect(jsonPath("$.mcpState").value("IDLE"))
                .andExpect(jsonPath("$.mcpTools").value(0));
    }

    @Test
    @Order(2)
    void statusListsEmptyToolsAndConfig() throws Exception {
        mockMvc.perform(get("/api/mcp/status"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.state").value("IDLE"))
                .andExpect(jsonPath("$.enabled").value(true))
                .andExpect(jsonPath("$.connected").value(false))
                .andExpect(jsonPath("$.toolCount").value(0))
                .andExpect(jsonPath("$.tools").isEmpty())
                .andExpect(jsonPath("$.config.requestTimeout").exists());
    }

    @Test
    @Order(4)
    void toolsEndpointAndShutdownAreAvailable() throws Exception {
        mockMvc.perform(get("/api/mcp/tools"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.tools").isEmpty());
        mockMvc.perform(post("/api/mcp/shutdown"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.state").value("CLOSED"));
    }

    @Test
    @Order(3)
    void modelRequestLogIsExposed() throws Exception {
        mockMvc.perform(get("/api/model-requests"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.enabled").value(true))
                .andExpect(jsonPath("$.requests").isArray());
    }
}
