package com.ilyalivingstone.aiadvent.day19.composition;

import java.util.Locale;
import java.util.Set;

/**
 * Один шаг определения пайплайна.
 *
 * <p>Порядок задаётся полем {@code order}; orchestrator вызывает шаги строго по
 * возрастанию order. {@code inputFrom} определяет, что получает шаг:
 * {@code input} — исходный ввод пользователя, {@code previous} — фактический
 * структурированный результат предыдущего шага.</p>
 *
 * <p>{@code onEmpty} и {@code onError} управляют поведением при пустом
 * результате и ошибке инструмента: {@code stop} (по умолчанию) останавливает
 * цепочку, {@code skip} разрешает перейти к следующему шагу.</p>
 */
public record PipelineStep(int order, String toolName, String inputFrom,
                           String onEmpty, String onError) {

    public static final String FROM_INPUT = "input";
    public static final String FROM_PREVIOUS = "previous";
    public static final String ON_STOP = "stop";
    public static final String ON_SKIP = "skip";
    public static final Set<String> TOOLS = Set.of("search", "summarize", "saveToFile");
    public static final Set<String> INPUT_SOURCES = Set.of(FROM_INPUT, FROM_PREVIOUS);
    public static final Set<String> EMPTY_ACTIONS = Set.of(ON_STOP, ON_SKIP);
    public static final Set<String> ERROR_ACTIONS = Set.of(ON_STOP, ON_SKIP);

    public PipelineStep {
        if (order <= 0) {
            throw new PipelineValidationException("order шага должен быть положительным");
        }
        toolName = canonicalTool(toolName);
        if (!TOOLS.contains(toolName)) {
            throw new PipelineValidationException(
                    "Неизвестный toolName шага: " + toolName + ". Допустимо: search, summarize, saveToFile");
        }
        inputFrom = normalize(inputFrom);
        if (inputFrom.isEmpty()) {
            inputFrom = order == 1 ? FROM_INPUT : FROM_PREVIOUS;
        }
        if (!INPUT_SOURCES.contains(inputFrom)) {
            throw new PipelineValidationException(
                    "Некорректный inputFrom: " + inputFrom + ". Допустимо: input, previous");
        }
        onEmpty = normalize(onEmpty).isEmpty() ? ON_STOP : normalize(onEmpty);
        onError = normalize(onError).isEmpty() ? ON_STOP : normalize(onError);
        if (!EMPTY_ACTIONS.contains(onEmpty)) {
            throw new PipelineValidationException(
                    "Некорректный onEmpty: " + onEmpty + ". Допустимо: stop, skip");
        }
        if (!ERROR_ACTIONS.contains(onError)) {
            throw new PipelineValidationException(
                    "Некорректный onError: " + onError + ". Допустимо: stop, skip");
        }
    }

    private static String normalize(String value) {
        return value == null ? "" : value.strip().toLowerCase(Locale.ROOT);
    }

    /** Имена MCP-инструментов чувствительны к регистру: saveToFile, а не savetofile. */
    private static String canonicalTool(String value) {
        String normalized = normalize(value);
        return switch (normalized) {
            case "search" -> "search";
            case "summarize" -> "summarize";
            case "savetofile" -> "saveToFile";
            default -> normalized;
        };
    }

    /** Понятное описание шага для list_pipelines и UI. */
    public String describe() {
        String source = FROM_INPUT.equals(inputFrom)
                ? "исходный ввод" : "результат предыдущего шага";
        return order + ". " + toolName + " ← " + source
                + " · onEmpty=" + onEmpty + " · onError=" + onError;
    }
}
