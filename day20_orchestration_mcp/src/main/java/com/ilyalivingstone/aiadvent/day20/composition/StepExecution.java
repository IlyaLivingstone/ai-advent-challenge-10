package com.ilyalivingstone.aiadvent.day20.composition;

import java.util.Map;

/**
 * Фактический результат одного шага пайплайна.
 *
 * <p>{@code status}: completed | empty | error | skipped. {@code output} —
 * structuredContent, который вернул MCP-инструмент; именно он, а не
 * пересказ модели, передаётся на вход следующему шагу.</p>
 */
public record StepExecution(int order, String toolName, String namespacedName, String status,
                            Map<String, Object> arguments, Object output, String error,
                            long durationMs, boolean isError, boolean empty, String outputPreview) {

    public static final String COMPLETED = "completed";
    public static final String EMPTY = "empty";
    public static final String ERROR = "error";
    public static final String SKIPPED = "skipped";
}
