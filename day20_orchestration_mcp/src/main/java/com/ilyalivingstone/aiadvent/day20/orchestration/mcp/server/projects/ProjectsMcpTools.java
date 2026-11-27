package com.ilyalivingstone.aiadvent.day20.orchestration.mcp.server.projects;

import com.ilyalivingstone.aiadvent.day20.SecretRedactor;
import com.ilyalivingstone.aiadvent.day20.orchestration.domain.Project;
import com.ilyalivingstone.aiadvent.day20.orchestration.domain.ProjectNotFoundException;
import com.ilyalivingstone.aiadvent.day20.orchestration.domain.ProjectService;
import com.ilyalivingstone.aiadvent.day20.orchestration.mcp.server.McpServerTelemetry;
import io.modelcontextprotocol.server.McpServerFeatures;
import io.modelcontextprotocol.spec.McpSchema;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;
import tools.jackson.databind.json.JsonMapper;

/**
 * MCP-инструменты собственного сервера projects: {@code search} и
 * {@code get_project}.
 *
 * <p>Каждый успешный ответ отдаётся и текстом (JSON), и structuredContent;
 * ошибка — {@code isError=true} с фактическим текстом, без выдуманных данных.</p>
 */
@Component
public class ProjectsMcpTools {

    private static final Logger log = LoggerFactory.getLogger(ProjectsMcpTools.class);

    private final ProjectService projects;
    private final JsonMapper jsonMapper;
    private final McpServerTelemetry telemetry = new McpServerTelemetry();
    private final List<McpServerFeatures.SyncToolSpecification> specifications;

    public ProjectsMcpTools(ProjectService projects, JsonMapper jsonMapper) {
        this.projects = projects;
        this.jsonMapper = jsonMapper;
        this.specifications = List.of(searchTool(), getProjectTool());
    }

    public List<McpServerFeatures.SyncToolSpecification> specifications() {
        return specifications;
    }

    public List<McpSchema.Tool> definitions() {
        return specifications.stream().map(McpServerFeatures.SyncToolSpecification::tool).toList();
    }

    public McpServerTelemetry telemetry() {
        return telemetry;
    }

    private McpServerFeatures.SyncToolSpecification searchTool() {
        Map<String, Object> properties = new LinkedHashMap<>();
        properties.put("query", property("string",
                "Поисковый запрос по name/summary/tags проектов (минимум 1 символ)"));
        Map<String, Object> limit = property("integer",
                "Максимальное количество результатов (1..20, по умолчанию 5)");
        limit.put("minimum", 1);
        limit.put("maximum", 20);
        limit.put("default", 5);
        properties.put("limit", limit);
        return tool("search", "search",
                "Ищет проекты в детерминированном каталоге по name/summary/tags без учёта регистра. "
                        + "Возвращает {query, count, projects[]}; пустой результат — валидный ответ "
                        + "с count=0, а не ошибка. У проекта есть customerId клиента mock CRM.",
                schema(properties, List.of("query")),
                arguments -> {
                    List<Project> found = projects.search(optionalString(arguments, "query"),
                            optionalInt(arguments, "limit"));
                    Map<String, Object> result = new LinkedHashMap<>();
                    result.put("query", optionalString(arguments, "query"));
                    result.put("count", found.size());
                    result.put("projects", found.stream().map(ProjectsMcpTools::projectView).toList());
                    return result;
                });
    }

    private McpServerFeatures.SyncToolSpecification getProjectTool() {
        Map<String, Object> properties = new LinkedHashMap<>();
        properties.put("projectId", property("string",
                "Идентификатор проекта из search, например P-1001"));
        return tool("get_project", "get_project",
                "Возвращает один проект по projectId: {project:{id,name,customerId,status,tags[],"
                        + "summary,updatedAt}}. Неизвестный id — isError=true с текстом "
                        + "'Проект не найден: <id>'.",
                schema(properties, List.of("projectId")),
                arguments -> {
                    Project project = projects.get(requireString(arguments, "projectId"));
                    Map<String, Object> result = new LinkedHashMap<>();
                    result.put("project", projectView(project));
                    return result;
                });
    }

    private McpServerFeatures.SyncToolSpecification tool(
            String name, String title, String description, Map<String, Object> inputSchema,
            java.util.function.Function<Map<String, Object>, Object> action) {
        McpSchema.Tool definition = McpSchema.Tool.builder()
                .name(name)
                .title(title)
                .description(description)
                .inputSchema(inputSchema)
                .build();
        return McpServerFeatures.SyncToolSpecification.builder()
                .tool(definition)
                .callHandler((exchange, request) -> invoke(name, request.arguments(), action))
                .build();
    }

    private McpSchema.CallToolResult invoke(String tool, Map<String, Object> arguments,
                                            java.util.function.Function<Map<String, Object>, Object> action) {
        Map<String, Object> args = arguments == null ? Map.of() : arguments;
        long started = System.nanoTime();
        try {
            Object result = action.apply(args);
            String text = writeJson(result);
            long durationMs = elapsedMillis(started);
            telemetry.record(tool, args, false, null, durationMs, text);
            log.info("projects MCP tool={} ok=true durationMs={} args={}", tool, durationMs,
                    SecretRedactor.redact(args));
            return McpSchema.CallToolResult.builder()
                    .structuredContent(result)
                    .addTextContent(text)
                    .isError(false)
                    .build();
        } catch (ProjectNotFoundException error) {
            return failure(tool, args, started, "NOT_FOUND", error.getMessage());
        } catch (IllegalArgumentException error) {
            return failure(tool, args, started, "INVALID_ARGUMENTS", error.getMessage());
        } catch (RuntimeException error) {
            return failure(tool, args, started, "TOOL_ERROR",
                    error.getClass().getSimpleName() + ": " + error.getMessage());
        }
    }

    private McpSchema.CallToolResult failure(String tool, Map<String, Object> args, long started,
                                             String code, String message) {
        String text = message == null || message.isBlank()
                ? "MCP tool " + tool + " завершился ошибкой" : message;
        long durationMs = elapsedMillis(started);
        telemetry.record(tool, args, true, text, durationMs, null);
        log.warn("projects MCP tool={} ok=false code={} durationMs={} error={}",
                tool, code, durationMs, text);
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("error", text);
        body.put("code", code);
        body.put("tool", tool);
        return McpSchema.CallToolResult.builder()
                .structuredContent(body)
                .addTextContent(text)
                .isError(true)
                .build();
    }

    private static Map<String, Object> projectView(Project project) {
        Map<String, Object> view = new LinkedHashMap<>();
        view.put("id", project.id());
        view.put("name", project.name());
        view.put("customerId", project.customerId());
        view.put("status", project.status());
        view.put("tags", project.tags());
        view.put("summary", project.summary());
        view.put("updatedAt", project.updatedAt());
        return view;
    }

    private String writeJson(Object value) {
        try {
            return jsonMapper.writeValueAsString(value);
        } catch (RuntimeException error) {
            return String.valueOf(value);
        }
    }

    private static long elapsedMillis(long startedNanos) {
        return Math.max(0, (System.nanoTime() - startedNanos) / 1_000_000L);
    }

    private static String requireString(Map<String, Object> arguments, String name) {
        String value = optionalString(arguments, name);
        if (value == null || value.isBlank()) {
            throw new IllegalArgumentException("Поле " + name + " обязательно и не может быть пустым");
        }
        return value;
    }

    private static String optionalString(Map<String, Object> arguments, String name) {
        Object value = arguments == null ? null : arguments.get(name);
        if (value == null) {
            return null;
        }
        String text = String.valueOf(value).strip();
        return text.isEmpty() ? null : text;
    }

    private static Integer optionalInt(Map<String, Object> arguments, String name) {
        Object value = arguments == null ? null : arguments.get(name);
        if (value == null) {
            return null;
        }
        if (value instanceof Number number) {
            return number.intValue();
        }
        String text = String.valueOf(value).strip();
        if (text.isEmpty()) {
            return null;
        }
        try {
            return Integer.parseInt(text);
        } catch (NumberFormatException error) {
            throw new IllegalArgumentException("Поле " + name + " должно быть целым числом: " + value);
        }
    }

    private static Map<String, Object> schema(Map<String, Object> properties, List<String> required) {
        Map<String, Object> schema = new LinkedHashMap<>();
        schema.put("type", "object");
        schema.put("properties", properties);
        schema.put("required", required);
        return schema;
    }

    private static Map<String, Object> property(String type, String description) {
        Map<String, Object> property = new LinkedHashMap<>();
        property.put("type", type);
        property.put("description", description);
        return property;
    }
}
