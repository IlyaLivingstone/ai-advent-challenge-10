package com.ilyalivingstone.aiadvent.day17;

import static org.hamcrest.Matchers.containsString;
import static org.hamcrest.Matchers.endsWith;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;

/**
 * API собственного MCP-сервера доступно ещё до подключения MCP-клиента:
 * сервер и его инструменты описаны, а вызов честно возвращает 503, пока
 * MCP-клиент не установил сессию.
 */
@SpringBootTest(properties = {
        "app.agent.storage-dir=target/test-day17-mcp-server-api-sessions",
        "app.memory.dir=target/test-day17-mcp-server-api-memory",
        "app.invariants.dir=target/test-day17-mcp-server-api-invariants",
        "app.profile.dir=target/test-day17-mcp-server-api-profiles",
        "app.model-log.file=target/test-day17-mcp-server-api-model-requests.jsonl",
        "app.mcp.auto-connect=false"
})
@AutoConfigureMockMvc
class McpServerApiTest {

    @Autowired
    private MockMvc mockMvc;

    @Test
    void statusDescribesOwnServerAndClientState() throws Exception {
        mockMvc.perform(get("/api/mcp-server/status"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.server.name").value("crm-mock-server"))
                .andExpect(jsonPath("$.server.version").value("1.0.0"))
                .andExpect(jsonPath("$.server.endpoint").value("/mcp"))
                .andExpect(jsonPath("$.server.transport").value("streamable-http"))
                .andExpect(jsonPath("$.server.url").value(endsWith("/mcp")))
                .andExpect(jsonPath("$.server.toolCount").value(5))
                .andExpect(jsonPath("$.server.tools[0].name").value("get_customer"))
                .andExpect(jsonPath("$.server.tools[0].required[0]").value("customerId"))
                .andExpect(jsonPath("$.server.protocolVersions").isArray())
                .andExpect(jsonPath("$.client.state").value("IDLE"))
                .andExpect(jsonPath("$.client.connected").value(false))
                .andExpect(jsonPath("$.telemetry.calls").value(0))
                .andExpect(jsonPath("$.crm.customers").value(5))
                .andExpect(jsonPath("$.endpoints.crmBaseUrl").value(containsString("127.0.0.1")));
    }

    @Test
    void toolsEndpointShowsRegisteredSchemasAndEmptyClientCatalog() throws Exception {
        mockMvc.perform(get("/api/mcp-server/tools"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.server").value("crm-mock-server"))
                .andExpect(jsonPath("$.count").value(5))
                .andExpect(jsonPath("$.tools[0].name").value("get_customer"))
                .andExpect(jsonPath("$.tools[0].description").isNotEmpty())
                .andExpect(jsonPath("$.tools[1].name").value("list_customers"))
                .andExpect(jsonPath("$.tools[1].required").isEmpty())
                .andExpect(jsonPath("$.tools[3].name").value("create_ticket"))
                .andExpect(jsonPath("$.tools[3].required[1]").value("subject"))
                .andExpect(jsonPath("$.clientState").value("IDLE"))
                .andExpect(jsonPath("$.clientTools").isEmpty());
    }

    @Test
    void callWithoutClientSessionReturns503InsteadOfBypassingMcp() throws Exception {
        mockMvc.perform(post("/api/mcp-server/call")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"tool":"get_customer","arguments":{"customerId":"C-1001"}}
                                """))
                .andExpect(status().isServiceUnavailable())
                .andExpect(jsonPath("$.ok").value(false))
                .andExpect(jsonPath("$.code").value("MCP_UNAVAILABLE"))
                .andExpect(jsonPath("$.state").value("IDLE"))
                .andExpect(jsonPath("$.tool").value("mcp__crm__get_customer"));
    }

    @Test
    void callWithoutToolIsBadRequest() throws Exception {
        mockMvc.perform(post("/api/mcp-server/call")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"arguments\":{}}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.ok").value(false))
                .andExpect(jsonPath("$.code").value("INVALID_ARGUMENTS"));
    }

    @Test
    void healthExposesOwnMcpServerAndCrm() throws Exception {
        mockMvc.perform(get("/api/health"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.service").value("day17-mcp-server"))
                .andExpect(jsonPath("$.mcpState").value("IDLE"))
                .andExpect(jsonPath("$.mcpTools").value(0))
                .andExpect(jsonPath("$.mcpServer.name").value("crm-mock-server"))
                .andExpect(jsonPath("$.mcpServer.endpoint").value("/mcp"))
                .andExpect(jsonPath("$.mcpServer.tools").value(5))
                .andExpect(jsonPath("$.crm.customers").value(5))
                .andExpect(jsonPath("$.crm.tickets").value(6));
    }
}
