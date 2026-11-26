package com.ilyalivingstone.aiadvent.day19.composition;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import tools.jackson.databind.json.JsonMapper;

/** Персистентность определений, порядок шагов и контроль версий. */
class PipelineDefinitionStoreTest {

    private final JsonMapper jsonMapper = JsonMapper.builder().build();

    @TempDir
    Path tempDir;

    @Test
    void seedsDefaultSearchSummarizeSaveDefinitionsInOrder() {
        PipelineDefinitionStore store = newStore("pipeline-definitions.json");

        assertThat(store.count()).isEqualTo(2);
        PipelineDefinition definition = store.find("knowledge-report");
        assertThat(definition.name()).isEqualTo("Отчёт по знаниям");
        assertThat(definition.version()).isEqualTo(1);
        assertThat(definition.orderedSteps()).extracting(PipelineStep::toolName)
                .containsExactly("search", "summarize", "saveToFile");
        assertThat(definition.orderedSteps()).extracting(PipelineStep::order)
                .containsExactly(1, 2, 3);
        assertThat(definition.orderedSteps().getFirst().inputFrom()).isEqualTo("input");
        assertThat(definition.orderedSteps().get(1).inputFrom()).isEqualTo("previous");
        assertThat(definition.orderedSteps().get(2).onError()).isEqualTo("stop");
        assertThat(store.file()).exists();
    }

    @Test
    void definitionsSurviveRestartAndStepOrderIsNormalized() throws Exception {
        Path file = tempDir.resolve("pipeline-definitions.json");
        PipelineDefinitionStore first = newStore(file.getFileName().toString());
        PipelineDefinition created = first.create(new PipelineDefinitionStore.PipelineDefinitionRequest(
                "custom-order", "Порядок из файла", "проверка порядка",
                List.of(
                        new PipelineStep(3, "saveToFile", "previous", "stop", "stop"),
                        new PipelineStep(1, "search", "input", "stop", "stop"),
                        new PipelineStep(2, "summarize", "previous", "stop", "stop")
                ),
                null
        ));
        assertThat(created.version()).isEqualTo(1);
        assertThat(created.orderedSteps()).extracting(PipelineStep::toolName)
                .containsExactly("search", "summarize", "saveToFile");

        // Новый экземпляр читает тот же файл — имитация рестарта приложения.
        PipelineDefinitionStore restarted = newStore(file.getFileName().toString());
        PipelineDefinition loaded = restarted.find("custom-order");
        assertThat(loaded.name()).isEqualTo("Порядок из файла");
        assertThat(loaded.orderedSteps()).extracting(PipelineStep::order).containsExactly(1, 2, 3);
        assertThat(Files.readString(file)).contains("custom-order");
    }

    @Test
    void updateRequiresExpectedVersionAndIncrementsIt() {
        PipelineDefinitionStore store = newStore("pipeline-definitions.json");
        PipelineDefinition current = store.find("knowledge-report");

        assertThatThrownBy(() -> store.update("knowledge-report",
                new PipelineDefinitionStore.PipelineDefinitionRequest(
                        null, "Без версии", "", current.steps(), null)))
                .isInstanceOf(PipelineValidationException.class)
                .hasMessageContaining("expectedVersion");

        PipelineDefinition updated = store.update("knowledge-report",
                new PipelineDefinitionStore.PipelineDefinitionRequest(
                        null, "Новое имя", "обновлено", current.steps(), current.version()));
        assertThat(updated.version()).isEqualTo(2);
        assertThat(updated.name()).isEqualTo("Новое имя");
        assertThat(updated.createdAt()).isEqualTo(current.createdAt());

        assertThatThrownBy(() -> store.update("knowledge-report",
                new PipelineDefinitionStore.PipelineDefinitionRequest(
                        null, "Конфликт", "", current.steps(), 1)))
                .isInstanceOf(PipelineConflictException.class)
                .hasMessageContaining("Конфликт версий");
    }

    @Test
    void duplicateIdAndInvalidStepsAreRejected() {
        PipelineDefinitionStore store = newStore("pipeline-definitions.json");
        assertThatThrownBy(() -> store.create(new PipelineDefinitionStore.PipelineDefinitionRequest(
                "knowledge-report", "Дубликат", "", List.of(
                new PipelineStep(1, "search", "input", "stop", "stop")), null)))
                .isInstanceOf(PipelineConflictException.class);

        assertThatThrownBy(() -> store.create(new PipelineDefinitionStore.PipelineDefinitionRequest(
                "bad-first", "Плохой первый шаг", "", List.of(
                new PipelineStep(1, "summarize", "previous", "stop", "stop")), null)))
                .isInstanceOf(PipelineValidationException.class)
                .hasMessageContaining("Первый шаг");

        assertThatThrownBy(() -> store.create(new PipelineDefinitionStore.PipelineDefinitionRequest(
                "bad-tool", "Неизвестный инструмент", "", List.of(
                new PipelineStep(1, "unknown", "input", "stop", "stop")), null)))
                .isInstanceOf(PipelineValidationException.class)
                .hasMessageContaining("toolName");

        assertThatThrownBy(() -> store.create(new PipelineDefinitionStore.PipelineDefinitionRequest(
                "duplicate-order", "Дубликат order", "", List.of(
                new PipelineStep(1, "search", "input", "stop", "stop"),
                new PipelineStep(1, "summarize", "previous", "stop", "stop")), null)))
                .isInstanceOf(PipelineValidationException.class)
                .hasMessageContaining("Дубликат order");
    }

    @Test
    void unknownDefinitionGivesNotFound() {
        PipelineDefinitionStore store = newStore("pipeline-definitions.json");
        assertThatThrownBy(() -> store.find("missing"))
                .isInstanceOf(PipelineNotFoundException.class);
    }

    private PipelineDefinitionStore newStore(String filename) {
        PipelineDefinitionStore store = new PipelineDefinitionStore(jsonMapper,
                tempDir.resolve(filename).toString());
        store.init();
        return store;
    }
}
