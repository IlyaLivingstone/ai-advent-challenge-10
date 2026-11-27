package com.ilyalivingstone.aiadvent.day20.composition;

import java.util.List;
import java.util.Map;

/**
 * Текущий результат run_pipeline. Не сохраняется как PipelineRun: история
 * запусков не ведётся, результат возвращается модели через MCP tool result и
 * доступен API execute до следующего вызова.
 */
public record PipelineRunResult(boolean ok, String status, String definitionId,
                                String definitionName, int definitionVersion, String input,
                                List<StepExecution> steps, Integer stoppedAtOrder, String stopReason,
                                String summary, Map<String, Object> file, String startedAt,
                                String finishedAt, long durationMs) {

    public static final String STATUS_COMPLETED = "completed";
    public static final String STATUS_STOPPED_EMPTY = "stopped_empty";
    public static final String STATUS_STOPPED_ERROR = "stopped_error";

    public PipelineRunResult {
        steps = steps == null ? List.of() : List.copyOf(steps);
    }

    public boolean stopped() {
        return !STATUS_COMPLETED.equals(status);
    }
}
