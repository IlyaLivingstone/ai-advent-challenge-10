package com.ilyalivingstone.aiadvent.day18.scheduler;

import static org.assertj.core.api.Assertions.assertThat;

import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import tools.jackson.databind.json.JsonMapper;

/** Атомарное JSON-хранилище запусков/отчётов/расписания и mock-источник данных. */
class SchedulerDataStoreTest {

    private static final JsonMapper JSON = SchedulerTestFixtures.json();

    @TempDir
    Path dir;

    @Test
    void runIsSavedAtomicallyAndReadBackAfterRestart() throws Exception {
        RunStore store = new RunStore(JSON, dir.toString());
        Instant t0 = Instant.parse("2026-11-25T10:00:00Z");
        RunRecord first = SchedulerTestFixtures.run("task-a", "run-1", t0, "21.0");
        RunRecord second = SchedulerTestFixtures.run("task-a", "run-2", t0.plusSeconds(3600), "35.0");
        RunRecord other = SchedulerTestFixtures.run("task-b", "run-3", t0.plusSeconds(60), "18.0");
        store.save(first);
        store.save(second);
        store.save(other);

        assertThat(Files.list(dir.resolve("runs")))
                .allMatch(path -> path.getFileName().toString().endsWith(".json"))
                .hasSize(3);
        assertThat(Files.exists(dir.resolve("runs").resolve("run.tmp"))).isFalse();

        RunStore reloaded = new RunStore(JSON, dir.toString());
        assertThat(reloaded.find("run-2")).isPresent()
                .get().satisfies(run -> {
                    assertThat(run.result()).isEqualTo("35.0");
                    assertThat(run.toolTrace()).hasSize(1);
                    assertThat(run.toolTrace().get(0).tool())
                            .isEqualTo("mcp__scheduler__get_periodic_data");
                });
        assertThat(reloaded.query("task-a", null, null, null, 100))
                .extracting(RunRecord::runId).containsExactly("run-1", "run-2");
        assertThat(reloaded.query("task-a", t0.plusSeconds(30), t0.plusSeconds(7200), null, 100))
                .extracting(RunRecord::runId).containsExactly("run-2");
        assertThat(reloaded.query(null, t0, t0.plusSeconds(120), RunStatus.SUCCESS, 100))
                .extracting(RunRecord::runId).containsExactly("run-1", "run-3");
        assertThat(reloaded.stats()).containsEntry("total", 3);
    }

    @Test
    void summaryKeepsEveryRunId() {
        SummaryStore store = new SummaryStore(JSON, dir.toString());
        Instant now = Instant.now();
        SummaryRecord summary = new SummaryRecord("summary-1", "task-a", "Задача", now,
                now.minusSeconds(3600), now, 3, List.of("run-1", "run-2", "run-3"),
                "Сводка по всем запускам", "fake-model");
        store.save(summary);

        SummaryStore reloaded = new SummaryStore(JSON, dir.toString());
        SummaryRecord loaded = reloaded.find("summary-1").orElseThrow();
        assertThat(loaded.runIds()).containsExactly("run-1", "run-2", "run-3");
        assertThat(loaded.runCount()).isEqualTo(3);
        assertThat(loaded.content()).contains("Сводка");
        assertThat(reloaded.query("task-a", null, null, 10)).hasSize(1);
    }

    @Test
    void taskScheduleSurvivesRestart() {
        TaskStore store = new TaskStore(JSON, dir.toString());
        ScheduledTask task = SchedulerTestFixtures.task("task-restart", "Проверь датчик",
                ScheduleType.CRON, null, null, "0 */5 * * * *", true, true, "0 0 * * * *");
        store.save(List.of(task));

        TaskStore reloaded = new TaskStore(JSON, dir.toString());
        List<ScheduledTask> tasks = reloaded.load();
        assertThat(tasks).hasSize(1);
        ScheduledTask loaded = tasks.get(0);
        assertThat(loaded.id()).isEqualTo("task-restart");
        assertThat(loaded.scheduleType()).isEqualTo(ScheduleType.CRON);
        assertThat(loaded.cron()).isEqualTo("0 */5 * * * *");
        assertThat(loaded.reportEnabled()).isTrue();
        assertThat(loaded.reportCron()).isEqualTo("0 0 * * * *");
        assertThat(loaded.prompt()).isEqualTo("Проверь датчик");
        assertThat(loaded.enabled()).isTrue();
    }

    @Test
    void periodicSourceIsDeterministicForSameWindowAndChangesWithTime() {
        PeriodicDataService service = new PeriodicDataService();
        Instant at = Instant.parse("2026-11-25T12:34:20Z");
        PeriodicDataPoint first = service.sample(at, "task-a");
        PeriodicDataPoint second = service.sample(at.plusSeconds(39), "task-a");
        PeriodicDataPoint later = service.sample(at.plusSeconds(60), "task-a");

        assertThat(first.observedAt()).isEqualTo(Instant.parse("2026-11-25T12:34:00Z"));
        assertThat(first).isEqualTo(second);
        assertThat(later.sequence()).isEqualTo(first.sequence() + 1);
        assertThat(first.source()).isEqualTo("mock-sensor-station-7");
        assertThat(first.thresholds()).isNotEmpty();
        assertThat(service.sample(at, "task-b").temperatureC())
                .as("taskId влияет на выборку mock-источника")
                .isNotEqualTo(first.temperatureC());
    }

    @Test
    void periodParserSupportsShorthandAndIso() {
        Instant now = Instant.parse("2026-11-25T10:00:00Z");
        assertThat(TimePeriods.resolveFrom("15m", null, now)).isEqualTo(now.minusSeconds(900));
        assertThat(TimePeriods.resolveFrom("2h", null, now)).isEqualTo(now.minusSeconds(7200));
        assertThat(TimePeriods.resolveFrom("PT1H", null, now)).isEqualTo(now.minusSeconds(3600));
        assertThat(TimePeriods.resolveFrom("ignored", now.minusSeconds(5), now))
                .isEqualTo(now.minusSeconds(5));
        assertThat(TimePeriods.resolveFrom(null, null, now)).isNull();
    }

    @Test
    void dataServiceReadsRunsByPeriodAndTask() {
        RunStore runStore = new RunStore(JSON, dir.toString());
        SummaryStore summaryStore = new SummaryStore(JSON, dir.toString());
        SchedulerDataService data = new SchedulerDataService(runStore, summaryStore,
                new PeriodicDataService());
        Instant now = Instant.now();
        data.saveRun(SchedulerTestFixtures.run("task-period", "run-now", now, "ok"));
        data.saveRun(SchedulerTestFixtures.run("task-period", "run-old", now.minusSeconds(7200), "old"));

        Map<String, Object> lastHour = data.readRuns("task-period", "1h", null, null, null, 5000);
        assertThat(lastHour).containsEntry("count", 1);
        assertThat(((List<?>) lastHour.get("runIds")).stream().map(String::valueOf))
                .containsExactly("run-now");
        Map<String, Object> both = data.readRuns("task-period", null, now.minusSeconds(10_000),
                now.plusSeconds(10), null, 5000);
        assertThat(both).containsEntry("count", 2);
    }
}
