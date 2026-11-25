package com.ilyalivingstone.aiadvent.day18.scheduler;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.anyList;
import static org.mockito.Mockito.when;

import com.ilyalivingstone.aiadvent.day18.mcp.McpClientService;
import java.nio.file.Path;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.context.bean.override.mockito.MockitoBean;

/**
 * Живой сквозной сценарий Day 18: реальный MCP-сервер и MCP-клиент,
 * фоновый запуск по расписанию без пользовательского действия, модель
 * выбирает get_periodic_data, результат сохраняется в JSON, отчёт читает все
 * запуски периода и сохраняет полный перечень runIds.
 */
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT, properties = {
        "app.agent.storage-dir=target/test-day18-autonomous-sessions",
        "app.memory.dir=target/test-day18-autonomous-memory",
        "app.invariants.dir=target/test-day18-autonomous-invariants",
        "app.profile.dir=target/test-day18-autonomous-profiles",
        "app.model-log.file=target/test-day18-autonomous-model-requests.jsonl",
        "app.scheduler.enabled=true",
        "app.mcp.enabled=true",
        "app.mcp.auto-connect=false",
        "app.mcp.transport=http",
        "app.mcp.server-name=scheduler",
        "app.mcp.reconnect-attempts=2",
        "app.mcp.reconnect-delay=50ms",
        "app.mcp.request-timeout=10s",
        "app.mcp.initialization-timeout=10s"
})
class SchedulerAutonomousIntegrationTest {

    private static final Path SCHEDULER_DIR =
            Path.of("target/test-day18-autonomous-scheduler-" + UUID.randomUUID());

    @DynamicPropertySource
    static void schedulerDir(DynamicPropertyRegistry registry) {
        registry.add("app.scheduler.dir", SCHEDULER_DIR::toString);
    }

    @Autowired
    private SchedulerService scheduler;

    @Autowired
    private McpClientService mcp;

    @Autowired
    private RunStore runStore;

    @Autowired
    private SummaryStore summaryStore;

    @MockitoBean
    private SchedulerLlmClient llm;

    private final AtomicInteger runChatCalls = new AtomicInteger();

    @BeforeEach
    void connectMcpAndScriptModel() {
        if (mcp.state() != McpClientService.State.READY) {
            assertThat(mcp.connect(true))
                    .as("MCP-клиент должен подключиться к собственному серверу: %s",
                            mcp.status().get("lastError"))
                    .isTrue();
        }
        when(llm.model()).thenReturn("mock-deepseek");
        when(llm.chat(anyList(), anyList())).thenAnswer(invocation -> {
            List<Map<String, Object>> messages = invocation.getArgument(0);
            String system = String.valueOf(messages.get(0).get("content"));
            if (system.contains("аналитик")) {
                return SchedulerTestFixtures.finalTurn(
                        "Сводка: все запуски получены через MCP; аномалий нет");
            }
            int call = runChatCalls.incrementAndGet();
            if (call % 2 == 1) {
                return SchedulerTestFixtures.toolTurn(
                        "mcp__scheduler__get_periodic_data", "{}", "");
            }
            return SchedulerTestFixtures.finalTurn("Температура в норме, рекомендаций нет");
        });
    }

    @AfterEach
    void removeTasks() {
        scheduler.tasks().forEach(task -> {
            try {
                scheduler.delete(task.id());
            } catch (RuntimeException ignored) {
                // задача уже удалена
            }
        });
    }

    @Test
    void backgroundRunsChooseMcpToolAndReportCoversEveryRun() throws Exception {
        ScheduledTask task = scheduler.create(new ScheduledTaskRequest(
                "Датчик на складе",
                "Каждую секунду проверяй показания датчика и сообщай об аномалиях",
                "FIXED_RATE", null, null, 1L, "Europe/Moscow",
                true, false, null, null));

        await(() -> scheduler.task(task.id()).runCount() >= 2, 20_000,
                "фоновый планировщик должен выполнить минимум два запуска без пользователя");
        scheduler.pause(task.id());
        await(() -> scheduler.task(task.id()).status() != TaskStatus.RUNNING, 10_000,
                "запуск должен завершиться перед отчётом");

        List<RunRecord> runs = runStore.query(task.id(), null, null, null, 100);
        assertThat(runs).hasSizeGreaterThanOrEqualTo(2);
        assertThat(runs).allSatisfy(run -> {
            assertThat(run.status()).isEqualTo(RunStatus.SUCCESS);
            assertThat(run.toolTrace()).anySatisfy(trace ->
                    assertThat(trace.tool()).isEqualTo("mcp__scheduler__get_periodic_data"));
            assertThat(run.result()).contains("в норме");
        });
        assertThat((long) mcp.status().get("calls")).isGreaterThan(0);

        Instant from = task.createdAt();
        Instant to = Instant.now().plusSeconds(1);
        SummaryRecord summary = scheduler.runReport(task.id(), from, to);

        assertThat(summary).isNotNull();
        List<String> expectedIds = runs.stream().map(RunRecord::runId).toList();
        assertThat(summary.runIds()).containsExactlyElementsOf(expectedIds);
        assertThat(summary.runCount()).isEqualTo(runs.size());
        SummaryRecord stored = summaryStore.find(summary.summaryId()).orElseThrow();
        assertThat(stored.runIds()).containsExactlyElementsOf(expectedIds);
        assertThat(stored.content()).contains("Сводка");
        assertThat(scheduler.task(task.id()).lastReportId()).isEqualTo(summary.summaryId());
        assertThat(scheduler.task(task.id()).lastReportAt()).isNotNull();
    }

    @Test
    void readRunResultsSupportsPeriodShorthand() {
        String taskId = "period-task-" + UUID.randomUUID();
        Instant now = Instant.now();
        Map<String, Object> saved = mcp.call("mcp__scheduler__save_run_result", Map.of(
                "taskId", taskId,
                "runId", UUID.randomUUID().toString(),
                "timestamp", now.toString(),
                "status", "SUCCESS",
                "result", "period read"
        ));
        assertThat(saved).containsEntry("ok", true);
        Map<String, Object> read = mcp.call("mcp__scheduler__read_run_results", Map.of(
                "taskId", taskId, "period", "1h"));
        assertThat(read).containsEntry("ok", true);
        @SuppressWarnings("unchecked")
        Map<String, Object> structured = (Map<String, Object>) read.get("structuredContent");
        assertThat(structured).containsEntry("count", 1);
        assertThat(structured.get("from")).asString().isNotBlank();
    }

    private static void await(java.util.function.BooleanSupplier condition, long timeoutMs, String message)
            throws InterruptedException {
        long deadline = System.currentTimeMillis() + timeoutMs;
        while (System.currentTimeMillis() < deadline) {
            if (condition.getAsBoolean()) {
                return;
            }
            Thread.sleep(100);
        }
        throw new AssertionError(message);
    }
}
