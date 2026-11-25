package com.ilyalivingstone.aiadvent.day18.scheduler;

import static org.assertj.core.api.Assertions.assertThat;

import com.ilyalivingstone.aiadvent.day18.ToolDefinition;
import com.ilyalivingstone.aiadvent.day18.ToolRegistry;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.json.JsonMapper;

/** Tool-loop автономного запуска: prompt → модель → MCP tools → сохранение результата. */
class ScheduledAgentRunnerTest {

    private final JsonMapper jsonMapper = SchedulerTestFixtures.json();
    private final SchedulerProperties properties = new SchedulerProperties();

    @Test
    void modelChoosesMcpToolAndRunIsSavedThroughMcp() {
        FakeSchedulerMcpGateway gateway = new FakeSchedulerMcpGateway();
        ScriptedSchedulerLlm llm = new ScriptedSchedulerLlm()
                .enqueue(SchedulerTestFixtures.toolTurn(
                        "mcp__scheduler__get_periodic_data", "{}", ""))
                .enqueue(SchedulerTestFixtures.finalTurn("Температура 21.5 °C, норма"));
        ToolRegistry tools = SchedulerTestFixtures.toolRegistry(jsonMapper,
                "get_periodic_data", "read_run_results", "save_run_result", "save_summary", "read_summary");
        ScheduledAgentRunner runner = new ScheduledAgentRunner(llm, gateway, tools, jsonMapper, properties);
        ScheduledTask task = SchedulerTestFixtures.task("task-1", "Проверь датчик",
                ScheduleType.FIXED_DELAY, 60L, null, null, true, false, null);

        RunRecord run = runner.execute(task, "run-1", "manual");

        assertThat(run.status()).isEqualTo(RunStatus.SUCCESS);
        assertThat(run.result()).contains("21.5", "норма");
        assertThat(run.toolTrace()).hasSize(1);
        assertThat(run.toolTrace().get(0).tool()).isEqualTo("mcp__scheduler__get_periodic_data");
        assertThat(run.toolTrace().get(0).source()).isEqualTo("mcp");
        assertThat(gateway.callsFor("get_periodic_data")).hasSize(1);
        assertThat(gateway.callsFor("save_run_result")).hasSize(1);
        Map<String, Object> saved = gateway.savedRuns.get(0);
        assertThat(saved).containsEntry("runId", "run-1")
                .containsEntry("taskId", "task-1")
                .containsEntry("status", "SUCCESS");
        assertThat(String.valueOf(saved.get("result"))).contains("21.5");

        // Модель видит MCP data tools, но не инструменты сохранения, которыми владеет код.
        List<String> visible = llm.toolRequests.get(0).stream().map(ToolDefinition::name).toList();
        assertThat(visible).contains("mcp__scheduler__get_periodic_data",
                "mcp__scheduler__read_run_results", "current_time", "calculate");
        assertThat(visible).doesNotContain("mcp__scheduler__save_run_result",
                "mcp__scheduler__save_summary", "mcp__scheduler__read_summary");
    }

    @Test
    void failedLlmProducesErrorRunAndStillSavesIt() {
        FakeSchedulerMcpGateway gateway = new FakeSchedulerMcpGateway();
        ScriptedSchedulerLlm llm = new ScriptedSchedulerLlm();
        llm.failure = new IllegalStateException("DeepSeek недоступен");
        ToolRegistry tools = SchedulerTestFixtures.toolRegistry(jsonMapper, "get_periodic_data");
        ScheduledAgentRunner runner = new ScheduledAgentRunner(llm, gateway, tools, jsonMapper, properties);
        ScheduledTask task = SchedulerTestFixtures.task("task-fail", "Проверь датчик",
                ScheduleType.FIXED_DELAY, 60L, null, null, true, false, null);

        RunRecord run = runner.execute(task, "run-fail", "scheduled");

        assertThat(run.status()).isEqualTo(RunStatus.ERROR);
        assertThat(run.error()).contains("DeepSeek недоступен");
        assertThat(gateway.savedRuns).hasSize(1);
        assertThat(gateway.savedRuns.get(0)).containsEntry("status", "ERROR")
                .containsEntry("runId", "run-fail");
        assertThat(String.valueOf(gateway.savedRuns.get(0).get("error")))
                .contains("DeepSeek недоступен");
    }

    @Test
    void reportPromptContainsEveryRunIdNotOnlyLast() {
        FakeSchedulerMcpGateway gateway = new FakeSchedulerMcpGateway();
        ScriptedSchedulerLlm llm = new ScriptedSchedulerLlm()
                .enqueue(SchedulerTestFixtures.finalTurn("Сводка по трём запускам"));
        ToolRegistry tools = SchedulerTestFixtures.toolRegistry(jsonMapper, "get_periodic_data");
        ScheduledAgentRunner runner = new ScheduledAgentRunner(llm, gateway, tools, jsonMapper, properties);
        ScheduledTask task = SchedulerTestFixtures.task("task-report", "Проверь датчик",
                ScheduleType.FIXED_DELAY, 60L, null, null, true, true, "0 0 * * * *");
        Instant from = Instant.parse("2026-11-25T10:00:00Z");
        List<RunRecord> runs = List.of(
                SchedulerTestFixtures.run("task-report", "run-a", from.plusSeconds(10), "21.0"),
                SchedulerTestFixtures.run("task-report", "run-b", from.plusSeconds(70), "22.0"),
                SchedulerTestFixtures.run("task-report", "run-c", from.plusSeconds(130), "34.0")
        );

        SummaryRecord summary = runner.summarize(task, runs, from, from.plusSeconds(200), "summary-1");

        assertThat(summary.runIds()).containsExactly("run-a", "run-b", "run-c");
        assertThat(summary.runCount()).isEqualTo(3);
        assertThat(summary.content()).contains("Сводка");
        String prompt = String.valueOf(llm.requests.get(0).get(1).get("content"));
        assertThat(prompt).contains("run-a", "run-b", "run-c", "Всего запусков: 3");
        assertThat(llm.toolRequests.get(0)).isEmpty();
    }
}
