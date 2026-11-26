package com.ilyalivingstone.aiadvent.day19.mcp.server;

import com.ilyalivingstone.aiadvent.day19.SecretRedactor;
import com.ilyalivingstone.aiadvent.day19.composition.CompositionFileStore;
import com.ilyalivingstone.aiadvent.day19.composition.CompositionToolException;
import com.ilyalivingstone.aiadvent.day19.composition.PipelineConflictException;
import com.ilyalivingstone.aiadvent.day19.composition.PipelineDefinitionStore;
import com.ilyalivingstone.aiadvent.day19.composition.PipelineNotFoundException;
import com.ilyalivingstone.aiadvent.day19.composition.PipelineOrchestrator;
import com.ilyalivingstone.aiadvent.day19.composition.PipelineRunResult;
import com.ilyalivingstone.aiadvent.day19.composition.PipelineValidationException;
import com.ilyalivingstone.aiadvent.day19.composition.SearchCorpusService;
import com.ilyalivingstone.aiadvent.day19.composition.SummarizeService;
import io.modelcontextprotocol.server.McpServerFeatures;
import io.modelcontextprotocol.spec.McpSchema;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;
import tools.jackson.databind.json.JsonMapper;

/**
 * MCP-инструменты Day 19.
 *
 * <p>Собственный MCP-сервер отдаёт ровно то, что нужно для композиции:
 * {@code list_pipelines} (сопоставить имя/ID), {@code run_pipeline} (явная
 * точка входа для модели), {@code search} (детерминированный mock-корпус),
 * {@code summarize} (только непустой вход, forced error) и
 * {@code saveToFile} (атомарная запись в отдельный каталог).</p>
 *
 * <p>{@code run_pipeline} не вызывает сервисы напрямую: PipelineOrchestrator
 * идёт обратно через MCP-клиент, поэтому вложенные tools/call проходят тот же
 * протокол и видны в telemetry.</p>
 */
@Component
public class CompositionMcpTools {

    private static final Logger log = LoggerFactory.getLogger(CompositionMcpTools.class);

    private final PipelineDefinitionStore definitions;
    private final PipelineOrchestrator orchestrator;
    private final SearchCorpusService search;
    private final SummarizeService summarize;
    private final CompositionFileStore files;
    private final JsonMapper jsonMapper;
    private final McpServerTelemetry telemetry;
    private final List<McpServerFeatures.SyncToolSpecification> specifications;

    public CompositionMcpTools(PipelineDefinitionStore definitions,
                               PipelineOrchestrator orchestrator,
                               SearchCorpusService search,
                               SummarizeService summarize,
                               CompositionFileStore files,
                               JsonMapper jsonMapper,
                               McpServerTelemetry telemetry) {
        this.definitions = definitions;
        this.orchestrator = orchestrator;
        this.search = search;
        this.summarize = summarize;
        this.files = files;
        this.jsonMapper = jsonMapper;
        this.telemetry = telemetry;
        this.specifications = List.of(searchTool(), summarizeTool(), saveToFileTool());
    }

    public List<McpServerFeatures.SyncToolSpecification> specifications() {
        return specifications;
    }

    public List<McpSchema.Tool> definitions() {
        return specifications.stream().map(McpServerFeatures.SyncToolSpecification::tool).toList();
    }

    private McpServerFeatures.SyncToolSpecification listPipelines() {
        return tool("list_pipelines", "list_pipelines",
                "Возвращает сохранённые определения пайплайнов: id, name, version и упорядоченные шаги "
                        + "(toolName, inputFrom, onEmpty, onError). Вызывай первым, чтобы сопоставить "
                        + "название или id пайплайна из просьбы пользователя с definitionId для run_pipeline.",
                schema(new LinkedHashMap<>(), List.of()), arguments -> {
                    Map<String, Object> result = new LinkedHashMap<>();
                    result.put("count", definitions.count());
                    result.put("definitions", definitions.views());
                    return result;
                });
    }

    private McpServerFeatures.SyncToolSpecification runPipeline() {
        Map<String, Object> properties = new LinkedHashMap<>();
        properties.put("definitionId", property("string",
                "id сохранённого определения из list_pipelines (например knowledge-report)"));
        properties.put("input", property("string",
                "Исходный ввод пользователя. Передаётся первому шагу пайплайна (обычно search.query)."));
        McpSchema.Tool definition = McpSchema.Tool.builder()
                .name("run_pipeline")
                .title("run_pipeline")
                .description("Явная точка входа для модели: запускает сохранённый пайплайн строго по его "
                        + "порядку шагов. Backend сам вызывает search → summarize → saveToFile через MCP-клиент, "
                        + "передавая фактический результат предыдущего шага следующему. Модель не обязана "
                        + "вызывать шаги вручную. Если поиск пуст или summarize вернул ошибку, цепочка "
                        + "останавливается, saveToFile не вызывается, а результат приходит с isError=true "
                        + "и фактическим статусом каждого шага.")
                .inputSchema(schema(properties, List.of("definitionId", "input")))
                .build();
        return McpServerFeatures.SyncToolSpecification.builder()
                .tool(definition)
                .callHandler((exchange, request) -> {
                    Map<String, Object> arguments = request.arguments() == null
                            ? Map.of() : request.arguments();
                    long started = System.nanoTime();
                    try {
                        String definitionId = requireString(arguments, "definitionId");
                        String input = optionalString(arguments, "input");
                        PipelineRunResult result = orchestrator.execute(definitionId,
                                input == null ? "" : input);
                        String text = writeJson(result);
                        long durationMs = elapsedMillis(started);
                        telemetry.record("run_pipeline", arguments, !result.ok(),
                                result.ok() ? null : result.stopReason(), durationMs, text);
                        log.info("MCP run_pipeline definition={} status={} steps={} ok={}",
                                result.definitionId(), result.status(), result.steps().size(), result.ok());
                        return McpSchema.CallToolResult.builder()
                                .structuredContent(result)
                                .addTextContent(text)
                                .isError(!result.ok())
                                .build();
                    } catch (PipelineNotFoundException | PipelineValidationException
                             | PipelineConflictException error) {
                        return failure("run_pipeline", arguments, started, "INVALID_ARGUMENTS",
                                error.getMessage());
                    } catch (RuntimeException error) {
                        return failure("run_pipeline", arguments, started, "PIPELINE_ERROR",
                                error.getClass().getSimpleName() + ": " + error.getMessage());
                    }
                })
                .build();
    }

    private McpServerFeatures.SyncToolSpecification searchTool() {
        Map<String, Object> properties = new LinkedHashMap<>();
        properties.put("query", property("string", "Поисковый запрос по детерминированному mock-корпусу"));
        properties.put("mode", enumProperty(List.of("normal", "empty", "negative", "error"),
                "normal — обычный поиск (doc-error с маркером ошибки исключён); "
                        + "empty — принудительно пустой результат; negative/error — явно включить "
                        + "диагностический doc-error для негативного сценария"));
        return tool("search", "search",
                "Ищет в детерминированном mock-корпусе (MCP, композиция, pipeline, отчёты, Spring, сессии). "
                        + "Возвращает count, empty и results с id/title/snippet/score. Пустой результат — "
                        + "это валидный успешный ответ с empty=true и count=0; именно он останавливает цепочку. "
                        + "Документ doc-error с маркером [[summarize-error]] в обычном режиме не возвращается: "
                        + "только mode=negative/error или явный query summarize-error.",
                schema(properties, List.of("query")),
                arguments -> search.search(optionalString(arguments, "query"),
                        optionalString(arguments, "mode")));
    }

    private McpServerFeatures.SyncToolSpecification summarizeTool() {
        Map<String, Object> properties = new LinkedHashMap<>();
        properties.put("text", property("string",
                "Непустые входные данные: JSON результата search или обычный текст"));
        properties.put("mode", enumProperty(List.of("normal", "error"),
                "normal — сводка; error — принудительная ошибка isError=true"));
        return tool("summarize", "summarize",
                "Строит фактическую сводку только из непустых входных данных (JSON search извлекает "
                        + "title/snippet/sourceIds). Пустой вход — ошибка. mode=error принудительно возвращает "
                        + "isError=true; маркер [[summarize-error]] во входе делает то же самое детерминированно.",
                schema(properties, List.of("text")),
                arguments -> summarize.summarize(optionalString(arguments, "text"),
                        optionalString(arguments, "mode")));
    }

    private McpServerFeatures.SyncToolSpecification saveToFileTool() {
        Map<String, Object> properties = new LinkedHashMap<>();
        properties.put("filename", property("string",
                "Безопасное имя файла [A-Za-z0-9._-]; пусто — pipeline-result-<epoch>.json"));
        properties.put("content", property("string", "Непустое содержимое файла"));
        properties.put("format", enumProperty(List.of("json", "text"),
                "json (по умолчанию) или text"));
        return tool("saveToFile", "saveToFile",
                "Атомарно записывает результат в отдельный каталог data/composition/files "
                        + "(temp + atomic move). Возвращает filename, path, bytes, sha256 и preview. "
                        + "Имя проверяется: выход за пределы каталога невозможен; ошибка записи — isError=true.",
                schema(properties, List.of("content")),
                arguments -> files.save(optionalString(arguments, "filename"),
                        optionalString(arguments, "content"),
                        optionalString(arguments, "format")));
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
            log.info("MCP tool call tool={} ok=true durationMs={} args={}", tool, durationMs,
                    SecretRedactor.redact(args));
            return McpSchema.CallToolResult.builder()
                    .structuredContent(result)
                    .addTextContent(text)
                    .isError(false)
                    .build();
        } catch (CompositionToolException error) {
            return failure(tool, args, started, "TOOL_ERROR", error.getMessage());
        } catch (PipelineNotFoundException error) {
            return failure(tool, args, started, "NOT_FOUND", error.getMessage());
        } catch (PipelineValidationException | PipelineConflictException
                 | IllegalArgumentException error) {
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
        log.warn("MCP tool call tool={} ok=false code={} durationMs={} error={}", tool, code, durationMs, text);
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
            throw new PipelineValidationException("Отсутствует обязательный параметр " + name + " (string)");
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

    private static Map<String, Object> enumProperty(List<String> values, String description) {
        Map<String, Object> property = property("string", description);
        property.put("enum", new ArrayList<>(values));
        return property;
    }
}
