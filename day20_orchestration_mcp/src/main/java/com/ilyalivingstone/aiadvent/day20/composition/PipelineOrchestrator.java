package com.ilyalivingstone.aiadvent.day20.composition;

import com.ilyalivingstone.aiadvent.day20.mcp.McpToolInvoker;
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
 * Оркестратор композиции MCP-инструментов.
 *
 * <p>Читает сохранённое определение и вызывает шаги строго по возрастанию
 * {@code order} через настоящий MCP-клиент ({@link McpToolInvoker} →
 * Streamable HTTP → собственный MCP-сервер). Сервисы search/summarize/
 * saveToFile напрямую не вызываются: только {@code mcp__composition__*}.
 * Выход предыдущего шага (structuredContent) передаётся на вход следующему.</p>
 *
 * <p>После каждого шага проверяется фактический результат. Пустой результат
 * search при {@code onEmpty=stop} останавливает цепочку до summarize и
 * saveToFile. Ошибка summarize (isError=true) при {@code onError=stop}
 * останавливает цепочку до saveToFile. Ошибка не маскируется успехом:
 * итоговый run_pipeline возвращается с isError=true и фактическим текстом.</p>
 */
@Component
public class PipelineOrchestrator {

    private static final Logger log = LoggerFactory.getLogger(PipelineOrchestrator.class);
    public static final String NAMESPACE_PREFIX = "mcp__composition__";

    private final PipelineDefinitionStore store;
    private final McpToolInvoker mcp;
    private final JsonMapper jsonMapper;

    public PipelineOrchestrator(PipelineDefinitionStore store, McpToolInvoker mcp,
                                JsonMapper jsonMapper) {
        this.store = store;
        this.mcp = mcp;
        this.jsonMapper = jsonMapper;
    }

    /** Запуск по id: определение читается из персистентного хранилища. */
    public PipelineRunResult execute(String definitionId, String input) {
        if (definitionId == null || definitionId.isBlank()) {
            throw new PipelineValidationException("definitionId обязателен");
        }
        return execute(store.find(definitionId.strip()), input == null ? "" : input);
    }

    /** Запуск конкретного определения (используется API execute и тестами). */
    public PipelineRunResult execute(PipelineDefinition definition, String input) {
        if (definition == null) {
            throw new PipelineValidationException("Определение пайплайна обязательно");
        }
        String normalizedInput = input == null ? "" : input;
        Instant started = Instant.now();
        long startedNanos = System.nanoTime();
        List<StepExecution> steps = new ArrayList<>();
        Object previous = null;
        String previousText = "";
        String status = PipelineRunResult.STATUS_COMPLETED;
        Integer stoppedAtOrder = null;
        String stopReason = null;
        String summary = "";
        Map<String, Object> file = null;

        for (PipelineStep step : definition.orderedSteps()) {
            Map<String, Object> arguments = argumentsFor(step, definition, normalizedInput, previousText);
            String namespaced = NAMESPACE_PREFIX + step.toolName();
            long stepStarted = System.nanoTime();
            Map<String, Object> result;
            try {
                result = mcp.call(namespaced, arguments);
            } catch (RuntimeException error) {
                String message = message(error);
                StepExecution execution = new StepExecution(
                        step.order(), step.toolName(), namespaced, StepExecution.ERROR, arguments,
                        null, "MCP вызов не выполнен: " + message, elapsed(stepStarted), true, false, "");
                steps.add(execution);
                if (PipelineStep.ON_STOP.equals(step.onError())) {
                    status = PipelineRunResult.STATUS_STOPPED_ERROR;
                    stoppedAtOrder = step.order();
                    stopReason = "Шаг " + step.order() + " (" + step.toolName()
                            + ") завершился ошибкой транспорта: " + message
                            + ". saveToFile не вызывается.";
                    break;
                }
                previous = null;
                previousText = "";
                continue;
            }

            boolean isError = !Boolean.TRUE.equals(result.get("ok"));
            Object structured = result.get("structuredContent");
            String errorText = isError ? String.valueOf(result.getOrDefault("error", "isError=true")) : null;
            boolean empty = !isError && isEmpty(step.toolName(), structured);

            if (isError) {
                StepExecution execution = new StepExecution(
                        step.order(), step.toolName(), namespaced, StepExecution.ERROR, arguments,
                        structured, errorText, elapsed(stepStarted), true, false, preview(structured));
                steps.add(execution);
                if (PipelineStep.ON_STOP.equals(step.onError())) {
                    status = PipelineRunResult.STATUS_STOPPED_ERROR;
                    stoppedAtOrder = step.order();
                    stopReason = "Шаг " + step.order() + " (" + step.toolName()
                            + ") вернул isError=true: " + errorText
                            + ". Цепочка остановлена, ошибка не замаскирована успехом.";
                    break;
                }
                previous = null;
                previousText = "";
                continue;
            }

            if (empty) {
                StepExecution execution = new StepExecution(
                        step.order(), step.toolName(), namespaced, StepExecution.EMPTY, arguments,
                        structured, null, elapsed(stepStarted), false, true, preview(structured));
                steps.add(execution);
                if (PipelineStep.ON_STOP.equals(step.onEmpty())) {
                    status = PipelineRunResult.STATUS_STOPPED_EMPTY;
                    stoppedAtOrder = step.order();
                    stopReason = "Шаг " + step.order() + " (" + step.toolName()
                            + ") вернул пустой результат. Цепочка остановлена до следующих шагов.";
                    break;
                }
                previous = null;
                previousText = "";
                continue;
            }

            StepExecution execution = new StepExecution(
                    step.order(), step.toolName(), namespaced, StepExecution.COMPLETED, arguments,
                    structured, null, elapsed(stepStarted), false, false, preview(structured));
            steps.add(execution);
            previous = structured;
            previousText = textForNext(step.toolName(), structured, result);
            if ("summarize".equals(step.toolName()) && structured instanceof Map<?, ?> map) {
                Object text = map.get("summary");
                summary = text == null ? "" : String.valueOf(text);
            }
            if ("saveToFile".equals(step.toolName()) && structured instanceof Map<?, ?> map) {
                @SuppressWarnings("unchecked")
                Map<String, Object> saved = (Map<String, Object>) map;
                file = saved;
            }
            log.info("Пайплайн {} шаг {}/{} {} выполнен", definition.id(), step.order(),
                    definition.orderedSteps().size(), step.toolName());
        }

        boolean hasSaveStep = definition.orderedSteps().stream()
                .anyMatch(step -> "saveToFile".equals(step.toolName()));
        boolean ok = PipelineRunResult.STATUS_COMPLETED.equals(status) && (!hasSaveStep || file != null);
        if (PipelineRunResult.STATUS_COMPLETED.equals(status) && hasSaveStep && file == null) {
            status = PipelineRunResult.STATUS_STOPPED_ERROR;
            stopReason = "Пайплайн завершил шаги, но saveToFile не создал файл — happy path не выполнен.";
        }
        if (stoppedAtOrder != null) {
            log.warn("Пайплайн {} остановлен на шаге {}: {}", definition.id(), stoppedAtOrder, stopReason);
        }
        return new PipelineRunResult(
                ok,
                status,
                definition.id(),
                definition.name(),
                definition.version(),
                normalizedInput,
                steps,
                stoppedAtOrder,
                stopReason,
                summary,
                file,
                started.toString(),
                Instant.now().toString(),
                elapsed(startedNanos)
        );
    }

    private Map<String, Object> argumentsFor(PipelineStep step, PipelineDefinition definition,
                                             String input, String previousText) {
        String source = PipelineStep.FROM_INPUT.equals(step.inputFrom()) ? input : previousText;
        Map<String, Object> arguments = new LinkedHashMap<>();
        switch (step.toolName()) {
            case "search" -> arguments.put("query", source);
            case "summarize" -> arguments.put("text", source);
            case "saveToFile" -> {
                arguments.put("filename", definition.id() + "-"
                        + Instant.now().toEpochMilli() + "-"
                        + java.util.UUID.randomUUID().toString().substring(0, 8) + ".json");
                arguments.put("content", source);
                arguments.put("format", "json");
            }
            default -> throw new PipelineValidationException("Неизвестный инструмент: " + step.toolName());
        }
        return arguments;
    }

    private String textForNext(String toolName, Object structured, Map<String, Object> result) {
        if (structured != null) {
            try {
                return jsonMapper.writeValueAsString(structured);
            } catch (RuntimeException ignored) {
                // fall through to text content
            }
        }
        Object text = result.get("result");
        return text == null ? "" : String.valueOf(text);
    }

    private static boolean isEmpty(String toolName, Object structured) {
        if (!(structured instanceof Map<?, ?> map)) {
            return structured == null;
        }
        return switch (toolName) {
            case "search" -> Boolean.TRUE.equals(map.get("empty"))
                    || numberIsZero(map.get("count"))
                    || (map.get("results") instanceof List<?> list && list.isEmpty());
            case "summarize" -> Boolean.TRUE.equals(map.get("empty"))
                    || map.get("summary") == null
                    || String.valueOf(map.get("summary")).isBlank();
            case "saveToFile" -> numberIsZero(map.get("bytes"));
            default -> false;
        };
    }

    private static boolean numberIsZero(Object value) {
        return value instanceof Number number && number.longValue() == 0;
    }

    private String preview(Object structured) {
        if (structured == null) {
            return "";
        }
        try {
            String text = jsonMapper.writeValueAsString(structured);
            return text.length() > 320 ? text.substring(0, 320) + "…" : text;
        } catch (RuntimeException error) {
            return String.valueOf(structured);
        }
    }

    private static long elapsed(long startedNanos) {
        return Math.max(0, (System.nanoTime() - startedNanos) / 1_000_000L);
    }

    private static String message(Throwable error) {
        String message = error.getMessage();
        return message == null || message.isBlank() ? error.getClass().getSimpleName() : message;
    }
}
