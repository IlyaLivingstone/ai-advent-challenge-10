package com.ilyalivingstone.aiadvent.day16.mcp;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;

class McpSchemaMapperTest {

    @Test
    void mapsToolWithNamespaceAndValidatedSchema() {
        Map<String, Object> schema = new LinkedHashMap<>();
        schema.put("type", "object");
        schema.put("properties", Map.of(
                "path", Map.of("type", "string", "description", "Путь к файлу"),
                "head", Map.of("type", "number")
        ));
        schema.put("required", List.of("path"));

        McpToolMapping mapping = McpSchemaMapper.map("filesystem", List.of(
                new McpSession.McpToolDescriptor("read_text_file", null, schema)
        ), 100);

        assertThat(mapping.rejected()).isEmpty();
        assertThat(mapping.tools()).singleElement().satisfies(binding -> {
            assertThat(binding.namespacedName()).isEqualTo("mcp__filesystem__read_text_file");
            assertThat(binding.serverName()).isEqualTo("filesystem");
            assertThat(binding.remoteName()).isEqualTo("read_text_file");
            assertThat(binding.definition().name()).isEqualTo("mcp__filesystem__read_text_file");
            assertThat(binding.definition().mcp()).isTrue();
            assertThat(binding.definition().remoteName()).isEqualTo("read_text_file");
            assertThat(binding.definition().description()).isEqualTo("MCP-инструмент read_text_file");
            assertThat(binding.inputSchema()).containsEntry("type", "object")
                    .containsEntry("required", List.of("path"));
            assertThat(binding.inputSchema()).doesNotContainKey("additionalProperties");
        });
    }

    @Test
    void rejectsNonObjectSchema() {
        McpToolMapping mapping = McpSchemaMapper.map("filesystem", List.of(
                new McpSession.McpToolDescriptor("bad", "bad", Map.of("type", "array"))
        ), 100);
        assertThat(mapping.tools()).isEmpty();
        assertThat(mapping.rejected()).singleElement()
                .satisfies(tool -> assertThat(tool.reason()).contains("type=object"));
    }

    @Test
    void rejectsRequiredFieldWithoutProperty() {
        Map<String, Object> schema = Map.of(
                "type", "object",
                "properties", Map.of("path", Map.of("type", "string")),
                "required", List.of("unknown")
        );
        McpToolMapping mapping = McpSchemaMapper.map("filesystem", List.of(
                new McpSession.McpToolDescriptor("read_text_file", "read", schema)
        ), 100);
        assertThat(mapping.tools()).isEmpty();
        assertThat(mapping.rejected()).singleElement()
                .satisfies(tool -> assertThat(tool.reason()).contains("required"));
    }

    @Test
    void rejectsBlankNameAndDuplicate() {
        McpToolMapping mapping = McpSchemaMapper.map("filesystem", List.of(
                new McpSession.McpToolDescriptor("", "пусто", Map.of()),
                new McpSession.McpToolDescriptor("read", "one", Map.of()),
                new McpSession.McpToolDescriptor("read", "two", Map.of())
        ), 100);
        assertThat(mapping.tools()).hasSize(1);
        assertThat(mapping.rejected()).hasSize(2);
    }

    @Test
    void sanitizesNamespaceAndKeepsItUnderOpenAiLimit() {
        String longName = "very_long_tool_name_" + "x".repeat(120);
        McpToolMapping mapping = McpSchemaMapper.map("my server/1", List.of(
                new McpSession.McpToolDescriptor("read.file", "read file", Map.of()),
                new McpSession.McpToolDescriptor(longName, "long", Map.of())
        ), 100);

        assertThat(mapping.tools()).extracting(McpToolBinding::namespacedName)
                .contains("mcp__my_server_1__read_file");
        assertThat(mapping.tools()).extracting(McpToolBinding::namespacedName)
                .allMatch(name -> name.length() <= McpSchemaMapper.MAX_FUNCTION_NAME)
                .allMatch(name -> name.matches("^[A-Za-z0-9_-]+$"));
        String truncated = mapping.tools().get(1).namespacedName();
        assertThat(truncated).startsWith("mcp__my_server_1__very_long_tool_name_")
                .hasSizeLessThanOrEqualTo(McpSchemaMapper.MAX_FUNCTION_NAME);
        assertThat(McpSchemaMapper.namespace("my server/1", longName)).isEqualTo(truncated);
    }

    @Test
    void respectsMaxTools() {
        McpToolMapping mapping = McpSchemaMapper.map("filesystem", List.of(
                new McpSession.McpToolDescriptor("one", "1", Map.of()),
                new McpSession.McpToolDescriptor("two", "2", Map.of())
        ), 1);
        assertThat(mapping.tools()).hasSize(1);
        assertThat(mapping.rejected()).singleElement()
                .satisfies(tool -> assertThat(tool.reason()).contains("max-tools"));
    }

    @Test
    void acceptsComposedSchemaWithRefs() {
        Map<String, Object> schema = Map.of(
                "type", "object",
                "properties", Map.of("path", Map.of("$ref", "#/$defs/Path")),
                "$defs", Map.of("Path", Map.of("type", "string")),
                "required", List.of("path")
        );
        McpToolMapping mapping = McpSchemaMapper.map("filesystem", List.of(
                new McpSession.McpToolDescriptor("stat", "stat", schema)
        ), 10);
        assertThat(mapping.tools()).hasSize(1);
        assertThat(mapping.rejected()).isEmpty();
    }

    @Test
    void defaultsSchemaWhenServerOmitsIt() {
        McpToolMapping mapping = McpSchemaMapper.map("filesystem", List.of(
                new McpSession.McpToolDescriptor("list_directory", "list", null)
        ), 10);
        assertThat(mapping.tools()).singleElement().satisfies(binding -> {
            assertThat(binding.inputSchema()).containsEntry("type", "object")
                    .containsEntry("properties", Map.of())
                    .containsEntry("required", List.of());
        });
    }
}
