package com.ilyalivingstone.aiadvent.day18;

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

/** API собственного MCP-сервера Day 18 доступно до подключения MCP-клиента. */
@SpringBootTest(properties = {
        "app.agent.storage-dir=target/test-day18-mcp-server-api-sessions",
        "app.memory.dir=target/test-day18-mcp-server-api-memory",
        "app.invariants.dir=target/test-day18-mcp-server-api-invariants",
        "app.profile.dir=target/test-day18-mcp-server-api-profiles",
        "app.model-log.file=target/test-day18-mcp-server-api-model-requests.jsonl",
        "app.scheduler.dir=target/test-day18-mcp-server-api-scheduler",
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
                .andExpect(jsonPath("$.server.name").value("scheduler-data-server"))
                .andExpect(jsonPath("$.server.version").value("1.0.0"))
                .andExpect(jsonPath("$.server.endpoint").value("/mcp"))
                .andExpect(jsonPath("$.server.transport").value("streamable-http"))
                .andExpect(jsonPath("$.server.url").value(endsWith("/mcp")))
                .andExpect(jsonPath("$.server.toolCount").value(5))
                .andExpect(jsonPath("$.server.tools[0].name").value("get_periodic_data"))
                .andExpect(jsonPath("$.server.tools[1].name").value("save_run_result"))
                .andExpect(jsonPath("$.server.tools[1].required[0]").value("taskId"))
                .andExpect(jsonPath("$.server.protocolVersions").isArray())
                .andExpect(jsonPath("$.client.state").value("IDLE"))
                .andExpect(jsonPath("$.client.connected").value(false))
                .andExpect(jsonPath("$.telemetry.calls").value(0))
                .andExpect(jsonPath("$.data.periodic.source").value("mock-sensor-station-7"))
                .andExpect(jsonPath("$.endpoints.schedulerDataBaseUrl").value(containsString("127.0.0.1")));
    }

    @Test
    void toolsEndpointShowsRegisteredSchemas() throws Exception {
        mockMvc.perform(get("/api/mcp-server/tools"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.server").value("scheduler-data-server"))
                .andExpect(jsonPath("$.count").value(5))
                .andExpect(jsonPath("$.tools[0].name").value("get_periodic_data"))
                .andExpect(jsonPath("$.tools[0].description").isNotEmpty())
                .andExpect(jsonPath("$.tools[2].name").value("read_run_results"))
                .andExpect(jsonPath("$.tools[4].name").value("read_summary"))
                .andExpect(jsonPath("$.clientState").value("IDLE"))
                .andExpect(jsonPath("$.clientTools").isEmpty());
    }

    @Test
    void callWithoutClientSessionReturns503InsteadOfBypassingMcp() throws Exception {
        mockMvc.perform(post("/api/mcp-server/call")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"tool":"get_periodic_data","arguments":{}}
                                """))
                .andExpect(status().isServiceUnavailable())
                .andExpect(jsonPath("$.ok").value(false))
                .andExpect(jsonPath("$.code").value("MCP_UNAVAILABLE"))
                .andExpect(jsonPath("$.state").value("IDLE"))
                .andExpect(jsonPath("$.tool").value("mcp__scheduler__get_periodic_data"));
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
    void healthExposesOwnMcpServerAndScheduler() throws Exception {
        mockMvc.perform(get("/api/health"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.service").value("day18-scheduler-mcp"))
                .andExpect(jsonPath("$.mcpState").value("IDLE"))
                .andExpect(jsonPath("$.mcpTools").value(0))
                .andExpect(jsonPath("$.mcpServer.name").value("scheduler-data-server"))
                .andExpect(jsonPath("$.mcpServer.endpoint").value("/mcp"))
                .andExpect(jsonPath("$.mcpServer.tools").value(5))
                .andExpect(jsonPath("$.scheduler.enabled").value(false))
                .andExpect(jsonPath("$.runs.total").value(0))
                .andExpect(jsonPath("$.runs.reports").value(0));
    }
}
