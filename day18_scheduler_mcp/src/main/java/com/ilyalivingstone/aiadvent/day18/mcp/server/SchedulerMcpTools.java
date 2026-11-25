package com.ilyalivingstone.aiadvent.day18.mcp.server;

import com.ilyalivingstone.aiadvent.day18.SecretRedactor;
import com.ilyalivingstone.aiadvent.day18.scheduler.RunRecord;
import com.ilyalivingstone.aiadvent.day18.scheduler.RunStatus;
import com.ilyalivingstone.aiadvent.day18.scheduler.SchedulerDataApiClient;
import com.ilyalivingstone.aiadvent.day18.scheduler.SchedulerDataException;
import com.ilyalivingstone.aiadvent.day18.scheduler.SchedulerValidationException;
import com.ilyalivingstone.aiadvent.day18.scheduler.SummaryRecord;
import com.ilyalivingstone.aiadvent.day18.scheduler.ToolTraceEntry;
import io.modelcontextprotocol.server.McpServerFeatures;
import io.modelcontextprotocol.spec.McpSchema;
import java.time.Instant;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;
import tools.jackson.databind.json.JsonMapper;

/**
 * MCP-инструменты Day 18 вокруг mock API данных планировщика.
 *
 * <p>Инструменты описаны JSON-схемами и внутри execute вызывают REST
 * {@code /api/scheduler-data/**} через {@link SchedulerDataApiClient}. Так
 * модель, планировщик и отчёт проходят настоящий протокол MCP, а не обходят
 * его прямым вызовом сервиса.</p>
 */
@Component
public class SchedulerMcpTools {

    private static final Logger log = LoggerFactory.getLogger(SchedulerMcpTools.class);

    private final SchedulerDataApiClient data;
    private final JsonMapper jsonMapper;
    private final McpServerTelemetry telemetry;
    private final List<McpServerFeatures.SyncToolSpecification> specifications;

    public SchedulerMcpTools(SchedulerDataApiClient data, JsonMapper jsonMapper,
                             McpServerTelemetry telemetry) {
        this.data = data;
        this.jsonMapper = jsonMapper;
        this.telemetry = telemetry;
        this.specifications = List.of(
                getPeriodicData(), saveRunResult(), readRunResults(), saveSummary(), readSummary());
    }

    public List<McpServerFeatures.SyncToolSpecification> specifications() {
        return specifications;
    }

    public List<McpSchema.Tool> definitions() {
        return specifications.stream().map(McpServerFeatures.SyncToolSpecification::tool).toList();
    }

    private McpServerFeatures.SyncToolSpecification getPeriodicData() {
        Map<String, Object> properties = new LinkedHashMap<>();
        properties.put("at", property("string",
                "Необязательный ISO-8601 Instant снимка. Пусто — текущее время. "
                        + "Источник детерминирован для одного минутного окна."));
        properties.put("taskId", property("string",
                "Необязательный id периодической задачи: влияет на выборку источника."));
        return tool("get_periodic_data", "get_periodic_data",
                "Возвращает актуальные показания mock-датчика (температура, влажность, давление, CO2, "
                        + "ветер, батарея, state/anomaly). Данные детерминированно меняются от минутного "
                        + "окна: каждый фоновый запуск получает свой снимок. Источник — REST mock API "
                        + "/api/scheduler-data/periodic, а не запомненный результат.",
                schema(properties, List.of()), arguments -> {
                    Instant at = instant(arguments.get("at"));
                    String taskId = optionalString(arguments, "taskId");
                    return data.periodic(at, taskId);
                });
    }

    private McpServerFeatures.SyncToolSpecification saveRunResult() {
        Map<String, Object> properties = new LinkedHashMap<>();
        properties.put("taskId", property("string", "id периодической задачи"));
        properties.put("runId", property("string", "Уникальный id запуска (UUID)"));
        properties.put("taskName", property("string", "Человекочитаемое имя задачи"));
        properties.put("timestamp", property("string", "ISO-8601 время запуска"));
        properties.put("startedAt", property("string", "ISO-8601 начало запуска"));
        properties.put("finishedAt", property("string", "ISO-8601 завершение запуска"));
        properties.put("status", enumProperty(List.of("SUCCESS", "ERROR", "RUNNING"),
                "Итог запуска; по умолчанию SUCCESS"));
        properties.put("prompt", property("string", "Prompt пользователя, отправленный модели"));
        properties.put("result", property("string", "Финальный результат модели"));
        properties.put("error", property("string", "Текст ошибки для status=ERROR"));
        properties.put("rounds", integerProperty("Количество раундов tool-loop"));
        properties.put("durationMs", integerProperty("Длительность запуска в миллисекундах"));
        properties.put("model", property("string", "Имя модели"));
        properties.put("source", property("string", "scheduled | manual"));
        properties.put("toolTrace", arrayProperty("Полная трасса вызовов инструментов", toolTraceSchema()));
        return tool("save_run_result", "save_run_result",
                "Атомарно сохраняет результат ОДНОГО запуска в JSON: runId, taskId, timestamp, status, "
                        + "toolTrace и result. Вызывается на каждый запуск, включая ошибки. "
                        + "Возвращает сохранённую запись; ошибка записи приходит как isError=true.",
                schema(properties, List.of("taskId", "runId", "result")), arguments ->
                        data.saveRun(toRunRecord(arguments)));
    }

    private McpServerFeatures.SyncToolSpecification readRunResults() {
        Map<String, Object> properties = new LinkedHashMap<>();
        properties.put("taskId", property("string", "Необязательный id задачи"));
        properties.put("period", property("string",
                "Период: 15m, 1h, 24h, 7d или ISO-8601 PT1H. Игнорируется, если задан from."));
        properties.put("from", property("string", "ISO-8601 начало периода (включительно)"));
        properties.put("to", property("string", "ISO-8601 конец периода (включительно)"));
        properties.put("status", enumProperty(List.of("SUCCESS", "ERROR", "RUNNING"),
                "Необязательный фильтр по статусу"));
        properties.put("limit", integerProperty("Максимум записей (по умолчанию 500, максимум 5000)"));
        return tool("read_run_results", "read_run_results",
                "Читает ВСЕ сохранённые запуски за период (или по from/to) из JSON-хранилища через REST "
                        + "mock API. Используется отчётом, чтобы собрать runIds всех запусков периода, "
                        + "а не только последнего. Возвращает count, runIds и полные записи runs.",
                schema(properties, List.of()), arguments -> data.readRuns(
                        optionalString(arguments, "taskId"),
                        optionalString(arguments, "period"),
                        instant(arguments.get("from")),
                        instant(arguments.get("to")),
                        parseStatus(arguments.get("status")),
                        integer(arguments.get("limit"))));
    }

    private McpServerFeatures.SyncToolSpecification saveSummary() {
        Map<String, Object> properties = new LinkedHashMap<>();
        properties.put("taskId", property("string", "id периодической задачи"));
        properties.put("taskName", property("string", "Имя задачи"));
        properties.put("summaryId", property("string", "Необязательный id отчёта (по умолчанию UUID)"));
        properties.put("from", property("string", "ISO-8601 начало периода отчёта"));
        properties.put("to", property("string", "ISO-8601 конец периода отчёта"));
        properties.put("runIds", arrayProperty("Полный перечень runId, попавших в отчёт", stringSchema()));
        properties.put("content", property("string", "LLM-сводка по всем запускам"));
        properties.put("model", property("string", "Имя модели"));
        return tool("save_summary", "save_summary",
                "Сохраняет LLM-отчёт по всем запускам периода вместе с полным перечнем runIds. "
                        + "Отчёт не может быть сохранён с пустым runIds: это подтверждает, что модель "
                        + "агрегировала все запуски, а не только последний.",
                schema(properties, List.of("taskId", "runIds", "content")), arguments ->
                        data.saveSummary(toSummaryRecord(arguments)));
    }

    private McpServerFeatures.SyncToolSpecification readSummary() {
        Map<String, Object> properties = new LinkedHashMap<>();
        properties.put("summaryId", property("string", "id отчёта"));
        properties.put("taskId", property("string", "Необязательный id задачи"));
        properties.put("from", property("string", "ISO-8601 начало периода"));
        properties.put("to", property("string", "ISO-8601 конец периода"));
        properties.put("limit", integerProperty("Максимум отчётов (по умолчанию 100)"));
        return tool("read_summary", "read_summary",
                "Читает сохранённые LLM-отчёты из JSON: по summaryId либо списком за период/по задаче. "
                        + "Возвращает content, runIds и границы периода.",
                schema(properties, List.of()), arguments -> data.readSummaries(
                        optionalString(arguments, "summaryId"),
                        optionalString(arguments, "taskId"),
                        instant(arguments.get("from")),
                        instant(arguments.get("to")),
                        integer(arguments.get("limit"))));
    }

    private RunRecord toRunRecord(Map<String, Object> arguments) {
        String taskId = requireString(arguments, "taskId");
        String runId = requireString(arguments, "runId");
        String result = optionalString(arguments, "result");
        String error = optionalString(arguments, "error");
        Instant timestamp = instant(arguments.get("timestamp"));
        Instant startedAt = instant(arguments.get("startedAt"));
        Instant finishedAt = instant(arguments.get("finishedAt"));
        Instant now = Instant.now();
        if (timestamp == null) {
            timestamp = startedAt == null ? now : startedAt;
        }
        if (startedAt == null) {
            startedAt = timestamp;
        }
        if (finishedAt == null) {
            finishedAt = now.isBefore(startedAt) ? startedAt : now;
        }
        List<ToolTraceEntry> trace = new ArrayList<>();
        Object rawTrace = arguments.get("toolTrace");
        if (rawTrace instanceof List<?> list) {
            for (Object item : list) {
                if (item == null) {
                    continue;
                }
                try {
                    trace.add(jsonMapper.convertValue(item, ToolTraceEntry.class));
                } catch (RuntimeException conversionError) {
                    throw new SchedulerValidationException("Некорректный элемент toolTrace: "
                            + conversionError.getMessage());
                }
            }
        }
        Integer rounds = integer(arguments.get("rounds"));
        Integer durationMs = integer(arguments.get("durationMs"));
        return new RunRecord(
                runId,
                taskId,
                optionalString(arguments, "taskName"),
                timestamp,
                startedAt,
                finishedAt,
                parseStatus(arguments.get("status")),
                optionalString(arguments, "prompt"),
                result == null ? "" : result,
                error == null ? "" : error,
                trace,
                rounds == null ? 0 : rounds,
                durationMs == null ? 0L : durationMs,
                optionalString(arguments, "model"),
                optionalString(arguments, "source")
        );
    }

    private SummaryRecord toSummaryRecord(Map<String, Object> arguments) {
        String taskId = requireString(arguments, "taskId");
        String content = requireString(arguments, "content");
        List<String> runIds = stringList(arguments.get("runIds"));
        if (runIds.isEmpty()) {
            throw new SchedulerValidationException(
                    "runIds обязателен: отчёт должен ссылаться на все запуски периода");
        }
        Instant now = Instant.now();
        Instant from = instant(arguments.get("from"));
        Instant to = instant(arguments.get("to"));
        return new SummaryRecord(
                optionalString(arguments, "summaryId"),
                taskId,
                optionalString(arguments, "taskName"),
                now,
                from == null ? now.minusSeconds(86_400) : from,
                to == null ? now : to,
                runIds.size(),
                runIds,
                content,
                optionalString(arguments, "model")
        );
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
        } catch (SchedulerDataException error) {
            return failure(tool, args, started, error.code(), error.getMessage());
        } catch (SchedulerValidationException error) {
            return failure(tool, args, started, "INVALID_ARGUMENTS", error.getMessage());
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
        log.warn("MCP tool call tool={} ok=false code={} durationMs={} error={}", tool, code, durationMs, text);
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("error", text);
        body.put("code", code);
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

    private static Instant instant(Object value) {
        if (value == null) {
            return null;
        }
        String text = String.valueOf(value).strip();
        if (text.isEmpty()) {
            return null;
        }
        try {
            return Instant.parse(text);
        } catch (RuntimeException error) {
            throw new SchedulerValidationException("Ожидается ISO-8601 Instant, получено: " + text);
        }
    }

    private static Integer integer(Object value) {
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
            return Integer.valueOf(text);
        } catch (NumberFormatException error) {
            throw new SchedulerValidationException("Ожидается целое число, получено: " + text);
        }
    }

    private static RunStatus parseStatus(Object value) {
        if (value == null || String.valueOf(value).isBlank()) {
            return RunStatus.SUCCESS;
        }
        try {
            return RunStatus.valueOf(String.valueOf(value).strip().toUpperCase(java.util.Locale.ROOT));
        } catch (IllegalArgumentException error) {
            throw new SchedulerValidationException("Неизвестный status запуска: " + value);
        }
    }

    private static List<String> stringList(Object value) {
        if (value instanceof List<?> list) {
            List<String> result = new ArrayList<>();
            for (Object item : list) {
                if (item != null && !String.valueOf(item).isBlank()) {
                    result.add(String.valueOf(item).strip());
                }
            }
            return result;
        }
        return List.of();
    }

    private static String requireString(Map<String, Object> arguments, String name) {
        String value = optionalString(arguments, name);
        if (value == null || value.isBlank()) {
            throw new SchedulerValidationException("Отсутствует обязательный параметр " + name + " (string)");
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

    private static Map<String, Object> integerProperty(String description) {
        return property("integer", description);
    }

    private static Map<String, Object> enumProperty(List<String> values, String description) {
        Map<String, Object> property = property("string", description);
        property.put("enum", values);
        return property;
    }

    private static Map<String, Object> arrayProperty(String description, Map<String, Object> items) {
        Map<String, Object> property = property("array", description);
        property.put("items", items);
        return property;
    }

    private static Map<String, Object> stringSchema() {
        return Map.of("type", "string");
    }

    private static Map<String, Object> toolTraceSchema() {
        Map<String, Object> properties = new LinkedHashMap<>();
        properties.put("at", property("string", "ISO-8601 время вызова"));
        properties.put("tool", property("string", "Имя инструмента, которое видел модель"));
        properties.put("remoteName", property("string", "Имя инструмента на MCP-сервере"));
        properties.put("source", property("string", "mcp | local"));
        properties.put("arguments", property("object", "Аргументы вызова"));
        properties.put("ok", property("boolean", "Успешен ли вызов"));
        properties.put("error", property("string", "Текст ошибки"));
        properties.put("resultPreview", property("string", "Превью результата"));
        properties.put("durationMs", integerProperty("Длительность вызова"));
        Map<String, Object> schema = new LinkedHashMap<>();
        schema.put("type", "object");
        schema.put("properties", properties);
        schema.put("required", List.of("tool"));
        return schema;
    }
}
