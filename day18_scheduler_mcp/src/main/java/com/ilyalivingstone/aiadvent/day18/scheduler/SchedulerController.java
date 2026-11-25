package com.ilyalivingstone.aiadvent.day18.scheduler;

import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.LinkedHashSet;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

/**
 * REST API управления фоновыми задачами, запусками и отчётами Day 18.
 *
 * <p>Основной сценарий — автономные запуски по расписанию. {@code run-now}
 * существует только для ручной демонстрации/теста и не заменяет планировщик.</p>
 */
@RestController
@RequestMapping("/api/scheduler")
public class SchedulerController {

    private final SchedulerService scheduler;
    private final RunStore runStore;
    private final SummaryStore summaryStore;
    private final SchedulerMcpGateway mcp;
    private final SchedulerOwnershipStore ownership;

    public SchedulerController(SchedulerService scheduler, RunStore runStore,
                               SummaryStore summaryStore, SchedulerMcpGateway mcp,
                               SchedulerOwnershipStore ownership) {
        this.scheduler = scheduler;
        this.runStore = runStore;
        this.summaryStore = summaryStore;
        this.mcp = mcp;
        this.ownership = ownership;
    }

    @GetMapping("/status")
    public Map<String, Object> status() {
        Map<String, Object> view = new LinkedHashMap<>();
        view.put("scheduler", scheduler.status());
        Map<String, Object> mcpView = new LinkedHashMap<>();
        mcpView.put("available", mcp.available());
        mcpView.put("tools", mcp.toolNames());
        view.put("mcp", mcpView);
        Map<String, Object> runs = runStore.stats();
        view.put("runs", runs);
        view.put("reports", summaryStore.all().size());
        return view;
    }

    @GetMapping("/tasks")
    public Map<String, Object> tasks(@RequestParam(required = false) String sessionId) {
        List<ScheduledTask> tasks = filterTasks(scheduler.tasks(), sessionId);
        Map<String, Object> view = new LinkedHashMap<>();
        view.put("count", tasks.size());
        view.put("tasks", tasks);
        return view;
    }

    @PostMapping("/tasks")
    @ResponseStatus(HttpStatus.CREATED)
    public ScheduledTask create(@RequestBody ScheduledTaskRequest request) {
        ScheduledTask task = scheduler.create(request);
        ownership.assign(task.id(), request.sessionId());
        return task;
    }

    @GetMapping("/tasks/{taskId}")
    public ScheduledTask task(@PathVariable String taskId) {
        return scheduler.task(taskId);
    }

    @PutMapping("/tasks/{taskId}")
    public ScheduledTask update(@PathVariable String taskId,
                                @RequestBody ScheduledTaskRequest request) {
        ScheduledTask task = scheduler.update(taskId, request);
        if (request.sessionId() != null && !request.sessionId().isBlank()) {
            ownership.assign(task.id(), request.sessionId());
        }
        return task;
    }

    @DeleteMapping("/tasks/{taskId}")
    public ScheduledTask delete(@PathVariable String taskId) {
        return scheduler.delete(taskId);
    }

    @PostMapping("/tasks/{taskId}/pause")
    public ScheduledTask pause(@PathVariable String taskId) {
        return scheduler.pause(taskId);
    }

    @PostMapping("/tasks/{taskId}/resume")
    public ScheduledTask resume(@PathVariable String taskId) {
        return scheduler.resume(taskId);
    }

    @PostMapping("/tasks/{taskId}/run-now")
    @ResponseStatus(HttpStatus.ACCEPTED)
    public Map<String, Object> runNow(@PathVariable String taskId) {
        SchedulerService.ManualRun accepted = scheduler.runNow(taskId);
        Map<String, Object> view = new LinkedHashMap<>(Map.of(
                "taskId", accepted.taskId(),
                "runId", accepted.runId(),
                "status", accepted.status(),
                "note", "Ручной запуск для проверки; основной сценарий — фоновые запуски по расписанию."));
        return view;
    }

    @GetMapping("/runs")
    public Map<String, Object> runs(@RequestParam(required = false) String taskId,
                                    @RequestParam(required = false) String status,
                                    @RequestParam(required = false) String from,
                                    @RequestParam(required = false) String to,
                                    @RequestParam(required = false) Integer limit,
                                    @RequestParam(required = false) String sessionId) {
        Set<String> allowed = ownership.taskIds(sessionId).stream().collect(java.util.stream.Collectors.toCollection(LinkedHashSet::new));
        List<RunRecord> runs = runStore.query(taskId, parseInstant(from), parseInstant(to),
                parseStatus(status), limit).stream()
                .filter(run -> sessionId == null || sessionId.isBlank() || allowed.contains(run.taskId()))
                .toList();
        Map<String, Object> view = new LinkedHashMap<>();
        view.put("count", runs.size());
        view.put("runs", runs);
        return view;
    }

    @GetMapping("/runs/{runId}")
    public RunRecord run(@PathVariable String runId) {
        return runStore.find(runId)
                .orElseThrow(() -> new SchedulerNotFoundException("Запуск не найден: " + runId));
    }

    @GetMapping("/reports")
    public Map<String, Object> reports(@RequestParam(required = false) String taskId,
                                       @RequestParam(required = false) Integer limit,
                                       @RequestParam(required = false) String sessionId) {
        Set<String> allowed = ownership.taskIds(sessionId).stream().collect(java.util.stream.Collectors.toCollection(LinkedHashSet::new));
        List<SummaryRecord> summaries = summaryStore.query(taskId, null, null, limit).stream()
                .filter(summary -> sessionId == null || sessionId.isBlank() || allowed.contains(summary.taskId()))
                .toList();
        Map<String, Object> view = new LinkedHashMap<>();
        view.put("count", summaries.size());
        view.put("reports", summaries);
        return view;
    }

    /** Алиас отчётов для сценария «runs + summary»: последние LLM-сводки. */
    @GetMapping("/summary")
    public Map<String, Object> summary(@RequestParam(required = false) String taskId,
                                       @RequestParam(required = false) Integer limit,
                                       @RequestParam(required = false) String sessionId) {
        return reports(taskId, limit, sessionId);
    }

    @GetMapping("/reports/{summaryId}")
    public SummaryRecord report(@PathVariable String summaryId) {
        return summaryStore.find(summaryId)
                .orElseThrow(() -> new SchedulerNotFoundException("Отчёт не найден: " + summaryId));
    }

    @PostMapping("/reports/run")
    public Map<String, Object> runReport(@RequestBody ReportRequest request) {
        if (request == null || request.taskId() == null || request.taskId().isBlank()) {
            throw new SchedulerValidationException("taskId обязателен");
        }
        SummaryRecord summary = scheduler.runReport(request.taskId(),
                parseInstant(request.from()), parseInstant(request.to()));
        Map<String, Object> view = new LinkedHashMap<>();
        if (summary == null) {
            view.put("created", false);
            view.put("message", "За период нет запусков: отчёт не создан");
            return view;
        }
        view.put("created", true);
        view.put("report", summary);
        return view;
    }

    @GetMapping("/mcp")
    public Map<String, Object> mcp() {
        Map<String, Object> view = new LinkedHashMap<>();
        view.put("available", mcp.available());
        view.put("tools", mcp.toolNames());
        view.put("serverEndpoint", "/mcp");
        Map<String, Object> diagnostics = new LinkedHashMap<>();
        diagnostics.put("status", "/api/mcp-server/status");
        diagnostics.put("tools", "/api/mcp-server/tools");
        diagnostics.put("call", "/api/mcp-server/call");
        view.put("diagnostics", diagnostics);
        return view;
    }

    private List<ScheduledTask> filterTasks(List<ScheduledTask> all, String sessionId) {
        if (sessionId == null || sessionId.isBlank()) return all;
        Set<String> ids = new LinkedHashSet<>(ownership.taskIds(sessionId));
        return all.stream().filter(task -> ids.contains(task.id())).toList();
    }

    private static Instant parseInstant(String value) {
        if (value == null || value.isBlank()) {
            return null;
        }
        try {
            return Instant.parse(value.strip());
        } catch (RuntimeException error) {
            throw new SchedulerValidationException("Ожидается ISO-8601 Instant: " + value);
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

    public record ReportRequest(String taskId, String from, String to) {
    }
}
