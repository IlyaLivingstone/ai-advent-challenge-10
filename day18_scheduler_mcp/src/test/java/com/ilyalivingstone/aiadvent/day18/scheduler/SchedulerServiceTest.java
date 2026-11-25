package com.ilyalivingstone.aiadvent.day18.scheduler;

import static org.assertj.core.api.Assertions.assertThat;

import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Clock;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.function.BooleanSupplier;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import tools.jackson.databind.json.JsonMapper;

/**
 * Проверки расписания, запрета overlap, shutdown, восстановления после
 * рестарта, ошибочного запуска и отчёта по всем runIds.
 */
class SchedulerServiceTest {

    private static final Clock CLOCK = Clock.systemUTC();
    private static final JsonMapper JSON = SchedulerTestFixtures.json();

    @TempDir
    Path dir;

    @Test
    void fixedRateTriggerRunsAutonomouslyWithoutUserAction() {
        FakeSchedulerMcpGateway gateway = new FakeSchedulerMcpGateway();
        ToolCallingSchedulerLlm llm = new ToolCallingSchedulerLlm();
        SchedulerService service = service(gateway, llm);
        try {
            service.start();
            ScheduledTask task = service.create(SchedulerTestFixtures.request(
                    "Проверь датчик", "FIXED_RATE", null, null, 1L, true, null));

            await(() -> service.task(task.id()).runCount() >= 2, 12_000,
                    "задача должна выполниться минимум дважды без пользовательского действия");

            ScheduledTask after = service.task(task.id());
            assertThat(after.runCount()).isGreaterThanOrEqualTo(2);
            assertThat(after.status()).isEqualTo(TaskStatus.IDLE);
            assertThat(after.nextRunAt()).isNotNull();
            assertThat(after.lastRunAt()).isNotNull();
            assertThat(gateway.callsFor("get_periodic_data")).isNotEmpty();
            assertThat(gateway.callsFor("save_run_result")).hasSizeGreaterThanOrEqualTo(2);
        } finally {
            service.shutdown();
        }
    }

    @Test
    void overlapOfSameTaskIsPrevented() throws Exception {
        FakeSchedulerMcpGateway gateway = new FakeSchedulerMcpGateway();
        BlockingSchedulerLlm llm = new BlockingSchedulerLlm();
        SchedulerService service = service(gateway, llm);
        java.util.concurrent.ExecutorService executor =
                java.util.concurrent.Executors.newSingleThreadExecutor();
        try {
            ScheduledTask task = service.create(SchedulerTestFixtures.request(
                    "Долгая проверка", "FIXED_RATE", null, null, 3600L, true, null));
            var first = executor.submit(() -> service.runOnce(task.id(), "run-1", "scheduled"));
            assertThat(llm.entered.await(8, java.util.concurrent.TimeUnit.SECONDS))
                    .as("первый запуск должен начаться").isTrue();

            // Пока первый запуск держит lock, второй триггер (ручной или
            // расписание) не должен запускать копию той же задачи.
            RunRecord overlapping = service.runOnce(task.id(), "run-2", "manual");
            assertThat(overlapping).isNull();
            ScheduledTask during = service.task(task.id());
            assertThat(during.overlapSkips()).isEqualTo(1);
            assertThat(during.status()).isEqualTo(TaskStatus.RUNNING);
            assertThat(llm.calls.get()).isEqualTo(1);

            llm.release.countDown();
            first.get(8, java.util.concurrent.TimeUnit.SECONDS);
            await(() -> service.task(task.id()).runCount() >= 1, 8_000,
                    "первый запуск должен завершиться после release");
            assertThat(service.task(task.id()).runCount()).isEqualTo(1);
        } finally {
            llm.release.countDown();
            executor.shutdownNow();
            service.shutdown();
        }
    }

    @Test
    void shutdownStopsFutureRuns() throws Exception {
        FakeSchedulerMcpGateway gateway = new FakeSchedulerMcpGateway();
        ScriptedSchedulerLlm llm = new ScriptedSchedulerLlm();
        SchedulerService service = service(gateway, llm);
        service.start();
        ScheduledTask task = service.create(SchedulerTestFixtures.request(
                "Проверь датчик", "FIXED_RATE", null, null, 1L, true, null));
        await(() -> service.task(task.id()).runCount() >= 1, 8_000, "первый запуск должен произойти");

        service.shutdown();
        int runsAtShutdown = service.task(task.id()).runCount();
        Thread.sleep(2_200);

        assertThat(service.task(task.id()).runCount()).isEqualTo(runsAtShutdown);
        assertThat(service.started()).isFalse();
        assertThat(service.status()).containsEntry("shuttingDown", true);
    }

    @Test
    void scheduleIsRestoredAfterRestart() throws Exception {
        FakeSchedulerMcpGateway gateway = new FakeSchedulerMcpGateway();
        SchedulerService first = service(gateway, new ScriptedSchedulerLlm());
        first.start();
        ScheduledTask created = first.create(SchedulerTestFixtures.request(
                "Проверь датчик", "FIXED_RATE", null, null, 3600L, true, null));
        assertThat(created.nextRunAt()).isNotNull();
        first.shutdown();

        assertThat(Files.exists(dir.resolve("tasks.json"))).isTrue();
        SchedulerService second = service(gateway, new ScriptedSchedulerLlm());
        try {
            assertThat(second.tasks()).extracting(ScheduledTask::id).containsExactly(created.id());
            second.start();
            ScheduledTask restored = second.task(created.id());
            assertThat(restored.enabled()).isTrue();
            assertThat(restored.nextRunAt()).isNotNull();
            assertThat(restored.prompt()).isEqualTo("Проверь датчик");
        } finally {
            second.shutdown();
        }
    }

    @Test
    void failedRunIsSavedAndTaskMovesToError() {
        FakeSchedulerMcpGateway gateway = new FakeSchedulerMcpGateway();
        ScriptedSchedulerLlm llm = new ScriptedSchedulerLlm();
        llm.failure = new IllegalStateException("model timeout");
        SchedulerService service = service(gateway, llm);
        try {
            service.create(SchedulerTestFixtures.request(
                    "Проверь датчик", "FIXED_DELAY", null, 60L, null, true, null));
            ScheduledTask task = service.tasks().get(0);

            RunRecord run = service.runOnce(task.id(), "run-failed", "manual");

            assertThat(run).isNotNull();
            assertThat(run.status()).isEqualTo(RunStatus.ERROR);
            assertThat(run.error()).contains("model timeout");
            ScheduledTask after = service.task(task.id());
            assertThat(after.status()).isEqualTo(TaskStatus.ERROR);
            assertThat(after.errorCount()).isEqualTo(1);
            assertThat(after.lastRunId()).isEqualTo("run-failed");
            assertThat(gateway.savedRuns).hasSize(1);
            assertThat(gateway.savedRuns.get(0)).containsEntry("status", "ERROR");
        } finally {
            service.shutdown();
        }
    }

    @Test
    void reportReadsAllRunsPeriodAndSavesAllRunIds() {
        FakeSchedulerMcpGateway gateway = new FakeSchedulerMcpGateway();
        ScriptedSchedulerLlm llm = new ScriptedSchedulerLlm()
                .enqueue(SchedulerTestFixtures.finalTurn("Все три запуска обработаны"));
        SchedulerService service = service(gateway, llm);
        try {
            ScheduledTask task = service.create(SchedulerTestFixtures.request(
                    "Проверь датчик", "FIXED_DELAY", null, 3600L, null, true, null));
            Instant from = Instant.parse("2026-11-25T10:00:00Z");
            List<RunRecord> runs = List.of(
                    SchedulerTestFixtures.run(task.id(), "run-1", from.plusSeconds(10), "21.0"),
                    SchedulerTestFixtures.run(task.id(), "run-2", from.plusSeconds(70), "22.0"),
                    SchedulerTestFixtures.run(task.id(), "run-3", from.plusSeconds(130), "35.0"));
            gateway.runsForRead = runs;

            SummaryRecord summary = service.runReport(task.id(), from, from.plusSeconds(300));

            assertThat(summary).isNotNull();
            assertThat(summary.runIds()).containsExactly("run-1", "run-2", "run-3");
            assertThat(summary.runCount()).isEqualTo(3);
            assertThat(gateway.callsFor("read_run_results")).hasSize(1);
            assertThat(gateway.savedSummaries).hasSize(1);
            Map<String, Object> saved = gateway.savedSummaries.get(0);
            assertThat(saved.get("runIds")).asList().containsExactly("run-1", "run-2", "run-3");
            assertThat(saved).containsEntry("taskId", task.id());
            assertThat(service.task(task.id()).lastReportId()).isEqualTo(summary.summaryId());
        } finally {
            service.shutdown();
        }
    }

    @Test
    void reportRunsOnItsOwnCronSchedule() {
        FakeSchedulerMcpGateway gateway = new FakeSchedulerMcpGateway();
        ScriptedSchedulerLlm llm = new ScriptedSchedulerLlm();
        SchedulerService service = service(gateway, llm);
        try {
            Instant now = Instant.now();
            gateway.runsForRead = List.of(
                    SchedulerTestFixtures.run("report-cron-task", "run-1", now.plusSeconds(1), "21.0"),
                    SchedulerTestFixtures.run("report-cron-task", "run-2", now.plusSeconds(2), "22.0"));
            service.start();
            ScheduledTask task = service.create(SchedulerTestFixtures.request(
                    "Проверь датчик", "FIXED_DELAY", null, 3600L, null, true, "*/1 * * * * *"));
            assertThat(task.reportEnabled()).isTrue();

            await(() -> !service.task(task.id()).lastReportId().isBlank(), 8_000,
                    "отчёт должен собраться по отдельному reportCron без пользовательского действия");
            assertThat(gateway.savedSummaries).isNotEmpty();
            assertThat(gateway.savedSummaries.get(0).get("runIds")).asList()
                    .containsExactly("run-1", "run-2");
            assertThat(service.task(task.id()).lastReportAt()).isNotNull();
        } finally {
            service.shutdown();
        }
    }

    private SchedulerService service(FakeSchedulerMcpGateway gateway, SchedulerLlmClient llm) {
        SchedulerProperties properties = new SchedulerProperties();
        properties.setDir(dir.toString());
        properties.setShutdownTimeoutSeconds(3);
        properties.setPoolSize(3);
        TaskStore store = new TaskStore(JSON, dir.toString());
        ScheduledAgentRunner runner = new ScheduledAgentRunner(llm, gateway,
                SchedulerTestFixtures.toolRegistry(JSON, "get_periodic_data", "read_run_results"),
                JSON, properties);
        return new SchedulerService(store, runner, gateway, properties, CLOCK, JSON);
    }

    private static void await(BooleanSupplier condition, long timeoutMs, String message) {
        long deadline = System.currentTimeMillis() + timeoutMs;
        while (System.currentTimeMillis() < deadline) {
            if (condition.getAsBoolean()) {
                return;
            }
            try {
                Thread.sleep(50);
            } catch (InterruptedException error) {
                Thread.currentThread().interrupt();
                throw new AssertionError("ожидание прервано", error);
            }
        }
        throw new AssertionError(message);
    }
}
