package com.ilyalivingstone.aiadvent.day20;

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

/** API собственного MCP-сервера Day 19 доступно до подключения MCP-клиента. */
@SpringBootTest(properties = {
        "app.agent.storage-dir=target/test-day20-mcp-server-api-sessions",
        "app.memory.dir=target/test-day20-mcp-server-api-memory",
        "app.invariants.dir=target/test-day20-mcp-server-api-invariants",
        "app.profile.dir=target/test-day20-mcp-server-api-profiles",
        "app.model-log.file=target/test-day20-mcp-server-api-model-requests.jsonl",
        "app.composition.definitions-file=target/test-day20-mcp-server-api/pipeline-definitions.json",
        "app.composition.files-dir=target/test-day20-mcp-server-api/files",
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
                .andExpect(jsonPath("$.server.name").value("composition-tools-server"))
                .andExpect(jsonPath("$.server.version").value("1.0.0"))
                .andExpect(jsonPath("$.server.endpoint").value("/mcp"))
                .andExpect(jsonPath("$.server.transport").value("streamable-http"))
                .andExpect(jsonPath("$.server.url").value(endsWith("/mcp")))
                .andExpect(jsonPath("$.server.toolCount").value(3))
                .andExpect(jsonPath("$.server.tools[0].name").value("search"))
                .andExpect(jsonPath("$.server.tools[1].name").value("summarize"))
                .andExpect(jsonPath("$.server.tools[2].name").value("saveToFile"))
                .andExpect(jsonPath("$.server.protocolVersions").isArray())
                .andExpect(jsonPath("$.client.state").value("IDLE"))
                .andExpect(jsonPath("$.client.connected").value(false))
                .andExpect(jsonPath("$.telemetry.calls").value(0))
                .andExpect(jsonPath("$.composition.definitions").value(2))
                .andExpect(jsonPath("$.composition.files").value(0))
                .andExpect(jsonPath("$.endpoints.mcp").value(endsWith("/mcp")));
    }

    @Test
    void toolsEndpointShowsRegisteredSchemas() throws Exception {
        mockMvc.perform(get("/api/mcp-server/tools"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.server").value("composition-tools-server"))
                .andExpect(jsonPath("$.count").value(3))
                .andExpect(jsonPath("$.tools[0].name").value("search"))
                .andExpect(jsonPath("$.tools[0].description").isNotEmpty())
                .andExpect(jsonPath("$.tools[1].name").value("summarize"))
                .andExpect(jsonPath("$.tools[2].name").value("saveToFile"))
                .andExpect(jsonPath("$.tools[0].inputSchema.properties.query.type").value("string"))
                .andExpect(jsonPath("$.clientState").value("IDLE"))
                .andExpect(jsonPath("$.clientTools").isEmpty());
    }

    @Test
    void callWithoutClientSessionReturns503InsteadOfBypassingMcp() throws Exception {
        mockMvc.perform(post("/api/mcp-server/call")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"tool":"search","arguments":{"query":"MCP"}}
                                """))
                .andExpect(status().isServiceUnavailable())
                .andExpect(jsonPath("$.ok").value(false))
                .andExpect(jsonPath("$.code").value("MCP_UNAVAILABLE"))
                .andExpect(jsonPath("$.state").value("IDLE"))
                .andExpect(jsonPath("$.tool").value("mcp__composition__search"));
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
    void healthExposesOwnMcpServerAndComposition() throws Exception {
        mockMvc.perform(get("/api/health"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.service").value("day20-mcp-composition"))
                .andExpect(jsonPath("$.mcpState").value("IDLE"))
                .andExpect(jsonPath("$.mcpTools").value(0))
                .andExpect(jsonPath("$.mcpServer.name").value("composition-tools-server"))
                .andExpect(jsonPath("$.mcpServer.endpoint").value("/mcp"))
                .andExpect(jsonPath("$.mcpServer.tools").value(3))
                .andExpect(jsonPath("$.composition.definitions").value(2))
                .andExpect(jsonPath("$.composition.files").value(0));
    }
}
