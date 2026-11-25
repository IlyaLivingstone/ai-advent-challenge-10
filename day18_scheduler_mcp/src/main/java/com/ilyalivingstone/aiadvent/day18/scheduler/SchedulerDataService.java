package com.ilyalivingstone.aiadvent.day18.scheduler;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.springframework.stereotype.Service;

/**
 * Фасад mock API вокруг JSON-хранилищ запусков и отчётов.
 *
 * <p>MCP-инструменты вызывают этот слой только через HTTP
 * ({@code /api/scheduler-data/**}), а не инжектируют сервис напрямую — так
 * планировщик и отчёт проходят реальный протокол MCP и реальный HTTP.</p>
 */
@Service
public class SchedulerDataService {

    private final RunStore runStore;
    private final SummaryStore summaryStore;
    private final PeriodicDataService periodicData;

    public SchedulerDataService(RunStore runStore, SummaryStore summaryStore, PeriodicDataService periodicData) {
        this.runStore = runStore;
        this.summaryStore = summaryStore;
        this.periodicData = periodicData;
    }

    public PeriodicDataPoint periodic(java.time.Instant at, String taskId) {
        return periodicData.sample(at, taskId);
    }

    public RunRecord saveRun(RunRecord run) {
        if (run == null) {
            throw new SchedulerValidationException("Тело запуска обязательно");
        }
        if (run.taskId().isBlank()) {
            throw new SchedulerValidationException("taskId обязателен");
        }
        if (run.runId().isBlank()) {
            throw new SchedulerValidationException("runId обязателен");
        }
        return runStore.save(run);
    }

    public Map<String, Object> readRuns(String taskId, String period, java.time.Instant from,
                                        java.time.Instant to, RunStatus status, Integer limit) {
        java.time.Instant now = java.time.Instant.now();
        java.time.Instant effectiveFrom = TimePeriods.resolveFrom(period, from, now);
        List<RunRecord> runs = runStore.query(taskId, effectiveFrom, to, status, limit);
        Map<String, Object> view = new LinkedHashMap<>();
        view.put("taskId", taskId == null ? "" : taskId);
        view.put("period", period == null ? "" : period);
        view.put("from", effectiveFrom == null ? null : effectiveFrom.toString());
        view.put("to", to == null ? now.toString() : to.toString());
        view.put("count", runs.size());
        view.put("runIds", runs.stream().map(RunRecord::runId).toList());
        view.put("runs", runs);
        return view;
    }

    public RunRecord run(String runId) {
        return runStore.find(runId)
                .orElseThrow(() -> new SchedulerNotFoundException("Запуск не найден: " + runId));
    }

    public SummaryRecord saveSummary(SummaryRecord summary) {
        if (summary == null) {
            throw new SchedulerValidationException("Тело отчёта обязательно");
        }
        if (summary.taskId().isBlank()) {
            throw new SchedulerValidationException("taskId обязателен");
        }
        if (summary.runIds().isEmpty()) {
            throw new SchedulerValidationException("runIds не может быть пустым: отчёт строится по всем запускам периода");
        }
        return summaryStore.save(summary);
    }

    public Map<String, Object> readSummaries(String summaryId, String taskId, java.time.Instant from,
                                             java.time.Instant to, Integer limit) {
        if (summaryId != null && !summaryId.isBlank()) {
            SummaryRecord summary = summaryStore.find(summaryId)
                    .orElseThrow(() -> new SchedulerNotFoundException("Отчёт не найден: " + summaryId));
            return summaryView(List.of(summary));
        }
        return summaryView(summaryStore.query(taskId, from, to, limit));
    }

    public Map<String, Object> summary(String summaryId) {
        return summaryStore.find(summaryId)
                .map(summary -> summaryView(List.of(summary)))
                .orElseThrow(() -> new SchedulerNotFoundException("Отчёт не найден: " + summaryId));
    }

    public Map<String, Object> stats() {
        Map<String, Object> view = new LinkedHashMap<>();
        view.put("runs", runStore.stats());
        view.put("summaries", summaryStore.all().size());
        Map<String, Object> periodic = new LinkedHashMap<>();
        periodic.put("source", PeriodicDataService.SOURCE);
        periodic.put("deterministic", true);
        view.put("periodic", periodic);
        return view;
    }

    public List<SummaryRecord> summaries(String taskId) {
        return summaryStore.query(taskId, null, null, 1000);
    }

    private Map<String, Object> summaryView(List<SummaryRecord> summaries) {
        Map<String, Object> view = new LinkedHashMap<>();
        view.put("count", summaries.size());
        view.put("runIds", summaries.stream().flatMap(summary -> summary.runIds().stream()).distinct().toList());
        view.put("summaries", summaries);
        return view;
    }
}
