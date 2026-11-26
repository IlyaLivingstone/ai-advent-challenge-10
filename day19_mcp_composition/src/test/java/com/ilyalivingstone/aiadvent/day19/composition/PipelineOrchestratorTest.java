package com.ilyalivingstone.aiadvent.day19.composition;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.json.JsonMapper;

/**
 * Оркестратор вызывает шаги строго по порядку через MCP-инструменты,
 * передаёт фактический output предыдущего шага и останавливает цепочку при
 * пустом search / ошибке summarize.
 */
class PipelineOrchestratorTest {

    private final JsonMapper jsonMapper = JsonMapper.builder().build();

    @Test
    void happyPathPassesActualOutputsAndWritesFile() throws Exception {
        List<String> calls = new ArrayList<>();
        List<Map<String, Object>> arguments = new ArrayList<>();
        PipelineOrchestrator orchestrator = orchestrator(calls, arguments, Map.of(
                "search", (args) -> Map.of(
                        "ok", true,
                        "structuredContent", Map.of(
                                "query", args.get("query"),
                                "count", 2,
                                "empty", false,
                                "results", List.of(
                                        Map.of("id", "doc-mcp", "title", "MCP протокол",
                                                "snippet", "JSON-RPC tools/call", "score", 4),
                                        Map.of("id", "doc-composition", "title", "Композиция",
                                                "snippet", "Выход одного шага — вход следующего", "score", 2)
                                ))),
                "summarize", (args) -> Map.of(
                        "ok", true,
                        "structuredContent", Map.of(
                                "summary", "Итоговая сводка: MCP и композиция",
                                "sourceIds", List.of("doc-mcp", "doc-composition"),
                                "sourceCount", 2,
                                "empty", false)),
                "saveToFile", (args) -> Map.of(
                        "ok", true,
                        "structuredContent", Map.of(
                                "filename", "knowledge-report-1.json",
                                "path", "/tmp/composition/knowledge-report-1.json",
                                "bytes", 128,
                                "sha256", "abc123"))
        ));

        PipelineRunResult result = orchestrator.execute(definition(), "MCP композиция инструментов");

        assertThat(result.ok()).isTrue();
        assertThat(result.status()).isEqualTo(PipelineRunResult.STATUS_COMPLETED);
        assertThat(result.steps()).hasSize(3);
        assertThat(result.steps()).extracting(StepExecution::toolName)
                .containsExactly("search", "summarize", "saveToFile");
        assertThat(calls).containsExactly(
                "mcp__composition__search",
                "mcp__composition__summarize",
                "mcp__composition__saveToFile");
        assertThat(result.steps()).extracting(StepExecution::status)
                .containsExactly(StepExecution.COMPLETED, StepExecution.COMPLETED, StepExecution.COMPLETED);

        // search получил исходный ввод пользователя.
        assertThat(arguments.get(0)).containsEntry("query", "MCP композиция инструментов");
        // summarize получил фактический структурированный результат search.
        String summarizeInput = String.valueOf(arguments.get(1).get("text"));
        assertThat(summarizeInput).contains("doc-mcp", "MCP протокол", "JSON-RPC tools/call");
        // saveToFile получил фактическую сводку summarize, а не пересказ модели.
        assertThat(String.valueOf(arguments.get(2).get("content")))
                .contains("Итоговая сводка: MCP и композиция", "doc-mcp");
        assertThat(arguments.get(2)).containsEntry("format", "json");
        assertThat(result.summary()).contains("Итоговая сводка");
        assertThat(result.file()).containsEntry("filename", "knowledge-report-1.json");
        assertThat(result.stoppedAtOrder()).isNull();
    }

    @Test
    void emptySearchStopsBeforeSummarizeAndSaveToFile() {
        List<String> calls = new ArrayList<>();
        List<Map<String, Object>> arguments = new ArrayList<>();
        PipelineOrchestrator orchestrator = orchestrator(calls, arguments, Map.of(
                "search", args -> Map.of(
                        "ok", true,
                        "structuredContent", Map.of(
                                "query", args.get("query"),
                                "count", 0,
                                "empty", true,
                                "results", List.of()))
        ));

        PipelineRunResult result = orchestrator.execute(definition(), "нет совпадений");

        assertThat(result.ok()).isFalse();
        assertThat(result.status()).isEqualTo(PipelineRunResult.STATUS_STOPPED_EMPTY);
        assertThat(result.stoppedAtOrder()).isEqualTo(1);
        assertThat(result.steps()).hasSize(1);
        assertThat(result.steps().getFirst().status()).isEqualTo(StepExecution.EMPTY);
        assertThat(result.steps().getFirst().empty()).isTrue();
        assertThat(result.file()).isNull();
        assertThat(result.stopReason()).contains("пустой результат").contains("до следующих шагов");
        assertThat(calls).containsExactly("mcp__composition__search");
    }

    @Test
    void summarizeErrorStopsBeforeSaveToFileAndIsNotMasked() {
        List<String> calls = new ArrayList<>();
        List<Map<String, Object>> arguments = new ArrayList<>();
        PipelineOrchestrator orchestrator = orchestrator(calls, arguments, Map.of(
                "search", args -> Map.of(
                        "ok", true,
                        "structuredContent", Map.of("count", 1, "empty", false,
                                "results", List.of(Map.of("id", "doc-1", "title", "T", "snippet", "S")))),
                "summarize", args -> Map.of(
                        "ok", false,
                        "isError", true,
                        "error", "summarize: принудительная ошибка",
                        "structuredContent", Map.of("error", "summarize: принудительная ошибка"))
        ));

        PipelineRunResult result = orchestrator.execute(definition(), "MCP");

        assertThat(result.ok()).isFalse();
        assertThat(result.status()).isEqualTo(PipelineRunResult.STATUS_STOPPED_ERROR);
        assertThat(result.stoppedAtOrder()).isEqualTo(2);
        assertThat(result.steps()).hasSize(2);
        StepExecution failed = result.steps().get(1);
        assertThat(failed.toolName()).isEqualTo("summarize");
        assertThat(failed.status()).isEqualTo(StepExecution.ERROR);
        assertThat(failed.isError()).isTrue();
        assertThat(failed.error()).contains("принудительная ошибка");
        assertThat(result.stopReason()).contains("isError=true")
                .contains("не замаскирована успехом");
        assertThat(result.file()).isNull();
        assertThat(calls).containsExactly("mcp__composition__search", "mcp__composition__summarize");
    }

    @Test
    void transportFailureAtSummarizeAlsoStopsBeforeSave() {
        List<String> calls = new ArrayList<>();
        List<Map<String, Object>> arguments = new ArrayList<>();
        PipelineOrchestrator orchestrator = orchestrator(calls, arguments, Map.of(
                "search", args -> Map.of(
                        "ok", true,
                        "structuredContent", Map.of("count", 1, "empty", false,
                                "results", List.of(Map.of("id", "doc-1")))),
                "summarize", args -> {
                    throw new IllegalStateException("MCP transport down");
                }
        ));

        PipelineRunResult result = orchestrator.execute(definition(), "MCP");

        assertThat(result.ok()).isFalse();
        assertThat(result.status()).isEqualTo(PipelineRunResult.STATUS_STOPPED_ERROR);
        assertThat(result.steps()).hasSize(2);
        assertThat(result.steps().get(1).error()).contains("MCP transport down");
        assertThat(result.file()).isNull();
        assertThat(calls).hasSize(2).doesNotContain("mcp__composition__saveToFile");
    }

    @Test
    void definitionOrderWinsOverDeclarationOrder() {
        List<String> calls = new ArrayList<>();
        PipelineOrchestrator orchestrator = orchestrator(calls, new ArrayList<>(), Map.of(
                "search", args -> Map.of("ok", true,
                        "structuredContent", Map.of("count", 1, "empty", false,
                                "results", List.of(Map.of("id", "doc-1", "title", "T", "snippet", "S")))),
                "summarize", args -> Map.of("ok", true,
                        "structuredContent", Map.of("summary", "Сводка", "empty", false, "sourceCount", 1)),
                "saveToFile", args -> Map.of("ok", true,
                        "structuredContent", Map.of("filename", "f.json", "bytes", 10))
        ));
        PipelineDefinition shuffled = new PipelineDefinition(
                "shuffled", "Shuffled", 1, "",
                List.of(
                        new PipelineStep(3, "saveToFile", "previous", "stop", "stop"),
                        new PipelineStep(1, "search", "input", "stop", "stop"),
                        new PipelineStep(2, "summarize", "previous", "stop", "stop")
                ),
                "now", "now");

        PipelineRunResult result = orchestrator.execute(shuffled, "MCP");

        assertThat(result.ok()).isTrue();
        assertThat(calls).containsExactly(
                "mcp__composition__search",
                "mcp__composition__summarize",
                "mcp__composition__saveToFile");
        assertThat(result.steps()).extracting(StepExecution::order).containsExactly(1, 2, 3);
    }

    @Test
    void completedWithoutFileIsNotSuccessWhenDefinitionRequiresSaveToFile() {
        PipelineOrchestrator orchestrator = orchestrator(new ArrayList<>(), new ArrayList<>(), Map.of(
                "search", args -> Map.of("ok", true,
                        "structuredContent", Map.of("count", 1, "empty", false,
                                "results", List.of(Map.of("id", "doc-1", "title", "T", "snippet", "S")))),
                "summarize", args -> Map.of("ok", true,
                        "structuredContent", Map.of("summary", "Сводка", "empty", false, "sourceCount", 1)),
                "saveToFile", args -> Map.of("ok", true,
                        "structuredContent", Map.of("filename", "f.json", "bytes", 0))
        ));

        PipelineRunResult result = orchestrator.execute(definition(), "MCP");

        assertThat(result.ok()).isFalse();
        assertThat(result.file()).isNull();
    }

    private PipelineOrchestrator orchestrator(List<String> calls, List<Map<String, Object>> arguments,
                                              Map<String, java.util.function.Function<Map<String, Object>,
                                                      Map<String, Object>>> responders) {
        return new PipelineOrchestrator(null, (name, args) -> {
            calls.add(name);
            arguments.add(new LinkedHashMap<>(args));
            String tool = name.substring("mcp__composition__".length());
            var responder = responders.get(tool);
            if (responder == null) {
                throw new IllegalStateException("Неожиданный MCP-инструмент: " + name);
            }
            return responder.apply(args);
        }, jsonMapper);
    }

    private static PipelineDefinition definition() {
        return new PipelineDefinition(
                "knowledge-report", "Отчёт по знаниям", 1, "",
                List.of(
                        new PipelineStep(1, "search", "input", "stop", "stop"),
                        new PipelineStep(2, "summarize", "previous", "stop", "stop"),
                        new PipelineStep(3, "saveToFile", "previous", "stop", "stop")
                ),
                "2026-01-01T00:00:00Z", "2026-01-01T00:00:00Z");
    }
}
