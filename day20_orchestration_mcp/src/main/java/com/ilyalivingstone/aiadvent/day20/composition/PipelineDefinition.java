package com.ilyalivingstone.aiadvent.day20.composition;

import java.util.Comparator;
import java.util.List;

/**
 * Сохранённое определение пайплайна: id, имя, версия и упорядоченные шаги.
 * Определения хранятся отдельным JSON-файлом и переживают рестарт приложения.
 */
public record PipelineDefinition(String id, String name, int version, String description,
                                 List<PipelineStep> steps, String createdAt, String updatedAt) {

    public PipelineDefinition {
        steps = steps == null ? List.of() : List.copyOf(steps);
    }

    /** Шаги в фактическом порядке вызова — источник истины для orchestrator. */
    public List<PipelineStep> orderedSteps() {
        return steps.stream()
                .sorted(Comparator.comparingInt(PipelineStep::order))
                .toList();
    }

    public String describeStep(int order) {
        return orderedSteps().stream()
                .filter(step -> step.order() == order)
                .findFirst()
                .map(PipelineStep::describe)
                .orElse("");
    }
}
