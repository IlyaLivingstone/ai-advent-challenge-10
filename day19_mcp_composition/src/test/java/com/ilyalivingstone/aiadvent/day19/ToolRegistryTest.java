package com.ilyalivingstone.aiadvent.day19;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.ilyalivingstone.aiadvent.day19.mcp.McpToolCatalog;
import java.util.Map;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.json.JsonMapper;

class ToolRegistryTest {

    private final JsonMapper jsonMapper = JsonMapper.builder().build();
    private final McpToolCatalog mcpCatalog = new McpToolCatalog();
    private final ToolRegistry tools = new ToolRegistry(mcpCatalog,
            (name, arguments) -> Map.of("ok", true), jsonMapper);

    @Test
    void calculatorRespectsPrecedence() {
        Map<String, Object> result = tools.execute("calculate", jsonMapper.readTree("{\"expression\":\"12 + 3 * 4\"}"));
        assertThat(result.get("result")).isEqualTo(24.0);
    }

    @Test
    void calculatorSupportsParentheses() {
        Map<String, Object> result = tools.execute("calculate", jsonMapper.readTree("{\"expression\":\"(12 + 3) * 4\"}"));
        assertThat(result.get("result")).isEqualTo(60.0);
    }

    @Test
    void calculatorRejectsDivisionByZero() {
        assertThatThrownBy(() -> tools.execute("calculate", jsonMapper.readTree("{\"expression\":\"10 / 0\"}")))
                .hasMessageContaining("Деление на ноль");
    }

    @Test
    void convertsCurrency() {
        Map<String, Object> result = tools.execute("convert_currency", jsonMapper.readTree("{\"amount\":925,\"from\":\"RUB\",\"to\":\"USD\"}"));
        assertThat(result.get("converted")).isEqualTo(10.0);
    }

    @Test
    void returnsMoscowTime() {
        Map<String, Object> result = tools.execute("current_time", jsonMapper.readTree("{\"timezone\":\"Europe/Moscow\"}"));
        assertThat(result.get("timezone")).isEqualTo("Europe/Moscow");
        assertThat(String.valueOf(result.get("time"))).contains("MSK");
    }

    @Test
    void toolSchemasContainLocalToolsWithoutMcp() {
        assertThat(tools.definitions()).hasSize(8).allMatch(tool -> !tool.mcp());
        assertThat(tools.localDefinitions()).extracting(ToolDefinition::name)
                .containsExactly("current_time", "calculate", "list_pipelines", "run_pipeline",
                        "task_pause", "task_resume", "task_transition", "convert_currency");
    }
}
