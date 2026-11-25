package com.ilyalivingstone.aiadvent.day18.scheduler;

import java.time.Instant;
import java.util.Map;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

/**
 * Mock API данных планировщика.
 *
 * <p>Это самостоятельный HTTP API: MCP-сервер вызывает его по HTTP из
 * инструментов {@code get_periodic_data}, {@code save_run_result},
 * {@code read_run_results}, {@code save_summary} и {@code read_summary}.
 * Прямого вызова {@link SchedulerDataService} из MCP-инструментов нет.</p>
 */
@RestController
@RequestMapping("/api/scheduler-data")
public class SchedulerDataController {

    private final SchedulerDataService data;

    public SchedulerDataController(SchedulerDataService data) {
        this.data = data;
    }

    @GetMapping("/periodic")
    public PeriodicDataPoint periodic(@RequestParam(required = false) String at,
                                      @RequestParam(required = false) String taskId) {
        Instant instant;
        try {
            instant = at == null || at.isBlank() ? Instant.now() : Instant.parse(at.strip());
        } catch (RuntimeException error) {
            throw new SchedulerValidationException("Параметр at должен быть ISO-8601 Instant: " + at);
        }
        return data.periodic(instant, taskId);
    }

    @PostMapping("/runs")
    @ResponseStatus(HttpStatus.CREATED)
    public RunRecord saveRun(@RequestBody RunRecord run) {
        return data.saveRun(run);
    }

    @GetMapping("/runs")
    public Map<String, Object> runs(@RequestParam(required = false) String taskId,
                                    @RequestParam(required = false) String period,
                                    @RequestParam(required = false) String from,
                                    @RequestParam(required = false) String to,
                                    @RequestParam(required = false) String status,
                                    @RequestParam(required = false) Integer limit) {
        return data.readRuns(taskId, period, parseInstant(from, "from"), parseInstant(to, "to"),
                parseStatus(status), limit);
    }

    @GetMapping("/runs/{runId}")
    public RunRecord run(@PathVariable String runId) {
        return data.run(runId);
    }

    @PostMapping("/summaries")
    @ResponseStatus(HttpStatus.CREATED)
    public SummaryRecord saveSummary(@RequestBody SummaryRecord summary) {
        return data.saveSummary(summary);
    }

    @GetMapping("/summaries")
    public Map<String, Object> summaries(@RequestParam(required = false) String summaryId,
                                         @RequestParam(required = false) String taskId,
                                         @RequestParam(required = false) String from,
                                         @RequestParam(required = false) String to,
                                         @RequestParam(required = false) Integer limit) {
        return data.readSummaries(summaryId, taskId, parseInstant(from, "from"), parseInstant(to, "to"), limit);
    }

    @GetMapping("/summaries/{summaryId}")
    public Map<String, Object> summary(@PathVariable String summaryId) {
        return data.summary(summaryId);
    }

    @GetMapping("/stats")
    public Map<String, Object> stats() {
        return data.stats();
    }

    private static Instant parseInstant(String value, String name) {
        if (value == null || value.isBlank()) {
            return null;
        }
        try {
            return Instant.parse(value.strip());
        } catch (RuntimeException error) {
            throw new SchedulerValidationException("Параметр " + name + " должен быть ISO-8601 Instant: " + value);
        }
    }

    private static RunStatus parseStatus(String value) {
        if (value == null || value.isBlank()) {
            return null;
        }
        try {
            return RunStatus.valueOf(value.strip().toUpperCase(java.util.Locale.ROOT));
        } catch (IllegalArgumentException error) {
            throw new SchedulerValidationException("Неизвестный status запуска: " + value);
        }
    }
}
