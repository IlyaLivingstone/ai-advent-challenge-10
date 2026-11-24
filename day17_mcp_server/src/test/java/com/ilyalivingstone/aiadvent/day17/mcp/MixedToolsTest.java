package com.ilyalivingstone.aiadvent.day17.mcp;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.ilyalivingstone.aiadvent.day17.ToolDefinition;
import com.ilyalivingstone.aiadvent.day17.ToolRegistry;
import java.util.List;
import java.util.Map;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.json.JsonMapper;

/** Модель одновременно видит локальные Day 6 инструменты и MCP-инструменты. */
class MixedToolsTest {

    private final JsonMapper jsonMapper = JsonMapper.builder().build();

    @Test
    void registryExposesLocalAndMcpSchemasTogether() {
        McpToolCatalog catalog = new McpToolCatalog();
        catalog.update("crm", McpSchemaMapper.map("crm", List.of(
                new McpSession.McpToolDescriptor("get_customer", "Возвращает клиента CRM",
                        Map.of("type", "object",
                                "properties", Map.of("customerId", Map.of("type", "string")),
                                "required", List.of("customerId"))),
                new McpSession.McpToolDescriptor("get_customer_tickets", "Возвращает тикеты клиента",
                        Map.of("type", "object",
                                "properties", Map.of("customerId", Map.of("type", "string")),
                                "required", List.of("customerId")))
        ), 100));
        ToolRegistry registry = new ToolRegistry(catalog,
                (name, arguments) -> Map.of("ok", true, "result", "mcp:" + name), jsonMapper);

        List<ToolDefinition> definitions = registry.definitions();
        assertThat(definitions).hasSize(8);
        assertThat(definitions).extracting(ToolDefinition::name)
                .contains("current_time", "calculate", "convert_currency", "task_transition",
                        "mcp__crm__get_customer", "mcp__crm__get_customer_tickets");
        assertThat(definitions).filteredOn(ToolDefinition::mcp).hasSize(2);
        assertThat(definitions).filteredOn(tool -> ToolDefinition.ORIGIN_LOCAL.equals(tool.origin()))
                .hasSize(6);

        Map<String, Object> openAiView = definitions.stream()
                .filter(tool -> tool.name().equals("mcp__crm__get_customer"))
                .findFirst().orElseThrow().toOpenAi();
        @SuppressWarnings("unchecked")
        Map<String, Object> function = (Map<String, Object>) openAiView.get("function");
        assertThat(function).containsEntry("name", "mcp__crm__get_customer");
        assertThat(function.get("parameters")).isInstanceOf(Map.class);
        assertThat(openAiView).doesNotContainKey("origin");
    }

    @Test
    void executesLocalAndMcpToolsThroughOneEntryPoint() {
        McpToolCatalog catalog = new McpToolCatalog();
        catalog.update("crm", McpSchemaMapper.map("crm", List.of(
                new McpSession.McpToolDescriptor("get_customer", "Возвращает клиента CRM",
                        Map.of("type", "object",
                                "properties", Map.of("customerId", Map.of("type", "string")),
                                "required", List.of("customerId")))
        ), 100));
        AtomicReference<String> invoked = new AtomicReference<>();
        AtomicReference<Map<String, Object>> invokedArguments = new AtomicReference<>();
        ToolRegistry registry = new ToolRegistry(catalog, (name, arguments) -> {
            invoked.set(name);
            invokedArguments.set(arguments);
            return Map.of("ok", true, "result", "client text");
        }, jsonMapper);

        Map<String, Object> local = registry.execute("calculate",
                jsonMapper.readTree("{\"expression\":\"2+2\"}"));
        assertThat(local.get("result")).isEqualTo(4.0);

        Map<String, Object> remote = registry.execute("mcp__crm__get_customer",
                jsonMapper.readTree("{\"customerId\":\"C-1001\"}"));
        assertThat(remote).containsEntry("result", "client text");
        assertThat(invoked.get()).isEqualTo("mcp__crm__get_customer");
        assertThat(invokedArguments.get()).containsEntry("customerId", "C-1001");

        assertThatThrownBy(() -> registry.execute("mcp__crm__delete_customer",
                jsonMapper.readTree("{}")))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessageContaining("Неизвестный инструмент");
    }

    @Test
    void afterCatalogClearOnlyLocalToolsRemain() {
        McpToolCatalog catalog = new McpToolCatalog();
        catalog.update("crm", McpSchemaMapper.map("crm", List.of(
                new McpSession.McpToolDescriptor("get_customer", "Возвращает клиента CRM", Map.of())
        ), 100));
        ToolRegistry registry = new ToolRegistry(catalog, (name, arguments) -> Map.of(), jsonMapper);
        assertThat(registry.definitions()).hasSize(7);
        catalog.clear();
        assertThat(registry.definitions()).hasSize(6).noneMatch(ToolDefinition::mcp);
    }
}
