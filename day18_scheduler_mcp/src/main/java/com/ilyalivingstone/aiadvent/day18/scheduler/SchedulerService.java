package com.ilyalivingstone.aiadvent.day18.scheduler;

import jakarta.annotation.PreDestroy;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneId;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ConcurrentMap;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.locks.ReentrantLock;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.context.event.ApplicationReadyEvent;
import org.springframework.context.event.EventListener;
import org.springframework.core.Ordered;
import org.springframework.core.annotation.Order;
import org.springframework.scheduling.Trigger;
import org.springframework.scheduling.TriggerContext;
import org.springframework.scheduling.concurrent.ThreadPoolTaskScheduler;
import org.springframework.scheduling.support.CronExpression;
import org.springframework.scheduling.support.CronTrigger;
import org.springframework.scheduling.support.SimpleTriggerContext;
import org.springframework.stereotype.Service;
import tools.jackson.databind.json.JsonMapper;

/**
 * Фоновый планировщик Day 18.
 *
 * <p>Задачи читаются из {@code tasks.json} при старте и восстанавливают
 * расписание без пользовательского действия. Каждый запуск выполняется в пуле
 * потоков; одна и та же задача не может выполняться параллельно сама с собой
 * (tryLock). При shutdown отменяются будущие срабатывания, текущий запуск
 * получает возможность завершиться, а расписание не порождает новые запуски.</p>
 */
@Service
public class SchedulerService {

    private static final Logger log = LoggerFactory.getLogger(SchedulerService.class);

    private final TaskStore taskStore;
    private final ScheduledAgentRunner runner;
    private final SchedulerMcpGateway mcp;
    private final SchedulerProperties properties;
    private final Clock clock;
    private final JsonMapper jsonMapper;
    private final ThreadPoolTaskScheduler pool;

    private final ConcurrentMap<String, ScheduledTask> tasks = new ConcurrentHashMap<>();
    private final ConcurrentMap<String, ScheduledFuture<?>> runFutures = new ConcurrentHashMap<>();
    private final ConcurrentMap<String, ScheduledFuture<?>> reportFutures = new ConcurrentHashMap<>();
    private final ConcurrentMap<String, ReentrantLock> runLocks = new ConcurrentHashMap<>();
    private final ConcurrentMap<String, ReentrantLock> reportLocks = new ConcurrentHashMap<>();
    private final Object monitor = new Object();
    private final AtomicBoolean started = new AtomicBoolean();
    private volatile boolean shuttingDown;
    private volatile String lastSchedulerError;

    public SchedulerService(TaskStore taskStore, ScheduledAgentRunner runner, SchedulerMcpGateway mcp,
                            SchedulerProperties properties, Clock clock, JsonMapper jsonMapper) {
        this.taskStore = taskStore;
        this.runner = runner;
        this.mcp = mcp;
        this.properties = properties;
        this.clock = clock;
        this.jsonMapper = jsonMapper;
        this.pool = new ThreadPoolTaskScheduler();
        this.pool.setPoolSize(Math.max(2, properties.getPoolSize()));
        this.pool.setThreadNamePrefix("day18-scheduler-");
        this.pool.setWaitForTasksToCompleteOnShutdown(true);
        this.pool.setAwaitTerminationSeconds(Math.max(1, properties.getShutdownTimeoutSeconds()));
        this.pool.setRemoveOnCancelPolicy(true);
        this.pool.initialize();
        try {
            for (ScheduledTask task : taskStore.load()) {
                tasks.put(task.id(), task);
            }
        } catch (RuntimeException error) {
            lastSchedulerError = error.getMessage();
            log.error("Не удалось загрузить задачи планировщика: {}", error.getMessage());
        }
    }

    @EventListener(ApplicationReadyEvent.class)
    @Order(Ordered.LOWEST_PRECEDENCE)
    public void onApplicationReady() {
        start();
    }

    /** Восстановить расписание после рестарта/старта приложения. */
    public void start() {
        if (!properties.isEnabled()) {
            log.info("Планировщик Day 18 выключен (app.scheduler.enabled=false)");
            return;
        }
        synchronized (monitor) {
            if (started.get()) {
                return;
            }
            shuttingDown = false;
            // Незавершённый RUNNING после падения процесса не должен навсегда
            // оставить задачу в этом статусе: сбрасываем в IDLE и планируем заново.
            tasks.replaceAll((id, task) -> task.status() == TaskStatus.RUNNING
                    ? task.withStatus(TaskStatus.IDLE, clock.instant()) : task);
            started.set(true);
            tasks.values().forEach(this::scheduleLocked);
            persistLocked();
            log.info("Планировщик Day 18 запущен: задач {}, включено {}",
                    tasks.size(), tasks.values().stream().filter(ScheduledTask::enabled).count());
        }
    }

    public ScheduledTask create(ScheduledTaskRequest request) {
        ScheduledTask task = build(null, request);
        synchronized (monitor) {
            tasks.put(task.id(), task);
            if (started.get()) {
                scheduleLocked(task);
            }
            persistLocked();
        }
        return task;
    }

    public ScheduledTask update(String taskId, ScheduledTaskRequest request) {
        synchronized (monitor) {
            ScheduledTask existing = requireTask(taskId);
            ScheduledTask updated = build(existing, request);
            tasks.put(taskId, updated);
            if (started.get()) {
                scheduleLocked(updated);
            }
            persistLocked();
            return updated;
        }
    }

    public ScheduledTask pause(String taskId) {
        synchronized (monitor) {
            ScheduledTask task = requireTask(taskId);
            cancel(taskId, runFutures);
            cancel(taskId, reportFutures);
            ScheduledTask paused = task.withEnabled(false, clock.instant()).withNextRunAt(null);
            tasks.put(taskId, paused);
            persistLocked();
            return paused;
        }
    }

    public ScheduledTask resume(String taskId) {
        synchronized (monitor) {
            ScheduledTask task = requireTask(taskId);
            ScheduledTask enabled = task.withEnabled(true, clock.instant());
            enabled = enabled.withNextRunAt(nextRunAt(enabled));
            tasks.put(taskId, enabled);
            if (started.get()) {
                scheduleLocked(enabled);
            }
            persistLocked();
            return enabled;
        }
    }

    public ScheduledTask delete(String taskId) {
        synchronized (monitor) {
            ScheduledTask task = requireTask(taskId);
            cancel(taskId, runFutures);
            cancel(taskId, reportFutures);
            tasks.remove(taskId);
            runLocks.remove(taskId);
            reportLocks.remove(taskId);
            persistLocked();
            return task;
        }
    }

    /**
     * Ручной запуск (только для проверки/демонстрации, не основной сценарий).
     * Возвращает runId сразу; выполнение идёт в фоне.
     */
    public ManualRun runNow(String taskId) {
        requireTask(taskId);
        ReentrantLock lock = runLocks.computeIfAbsent(taskId, key -> new ReentrantLock());
        if (lock.isLocked()) {
            throw new SchedulerConflictException("Задача уже выполняется, overlap запрещён: " + taskId);
        }
        String runId = UUID.randomUUID().toString();
        try {
            pool.execute(() -> {
                try {
                    runOnce(taskId, runId, "manual");
                } catch (RuntimeException error) {
                    log.warn("Ручной запуск {} завершился ошибкой: {}", runId, error.getMessage());
                }
            });
        } catch (RejectedExecutionException error) {
            throw new SchedulerConflictException("Планировщик уже остановлен: " + error.getMessage());
        }
        return new ManualRun(taskId, runId, "STARTED");
    }

    /**
     * Выполнить один запуск синхронно (используется расписанием и тестами).
     * При overlap возвращает null и инкрементирует overlapSkips задачи.
     */
    public RunRecord runOnce(String taskId, String runId, String source) {
        ScheduledTask task = requireTask(taskId);
        if (shuttingDown && !"manual".equals(source)) {
            log.info("Пропускаю запуск {}: планировщик останавливается", taskId);
            return null;
        }
        ReentrantLock lock = runLocks.computeIfAbsent(taskId, key -> new ReentrantLock());
        if (!lock.tryLock()) {
            markOverlapSkip(taskId);
            log.warn("Overlap задачи {} предотвращён: предыдущий запуск ещё выполняется", taskId);
            return null;
        }
        try {
            ScheduledTask current = requireTask(taskId);
            update(current.id(), ignored -> current.withRunStarted(runId, clock.instant()));
            RunRecord run;
            try {
                run = runner.execute(current, runId, source);
            } catch (RuntimeException error) {
                String message = error.getMessage() == null
                        ? error.getClass().getSimpleName() : error.getMessage();
                update(taskId, existing -> existing.withError(message,
                        existing.enabled() ? nextRunAt(existing) : null));
                return null;
            }
            Instant next = current.enabled() ? nextRunAt(current) : null;
            update(taskId, existing -> existing.withRunFinished(run, next));
            return run;
        } finally {
            lock.unlock();
        }
    }

    /**
     * Собрать LLM-отчёт по ВСЕМ запускам периода. Запуски читаются через
     * MCP read_run_results; результат сохраняется через MCP save_summary.
     *
     * @return null, если за период нет ни одного запуска (отчёт не создаётся)
     */
    public SummaryRecord runReport(String taskId, Instant from, Instant to) {
        ScheduledTask task = requireTask(taskId);
        ReentrantLock lock = reportLocks.computeIfAbsent(taskId, key -> new ReentrantLock());
        if (!lock.tryLock()) {
            throw new SchedulerConflictException("Отчёт по задаче уже собирается: " + taskId);
        }
        try {
            Instant effectiveFrom = from != null
                    ? from
                    : (task.lastReportAt() != null ? task.lastReportAt() : task.createdAt());
            Instant effectiveTo = to != null ? to : clock.instant();
            Map<String, Object> readArguments = new LinkedHashMap<>();
            readArguments.put("taskId", taskId);
            readArguments.put("from", effectiveFrom.toString());
            readArguments.put("to", effectiveTo.toString());
            readArguments.put("limit", properties.getReportRunLimit());
            Map<String, Object> readResult = mcp.call("read_run_results", readArguments);
            ensureMcpOk("read_run_results", readResult);
            List<RunRecord> runs = extractRuns(readResult);
            if (runs.isEmpty()) {
                log.info("Отчёт по задаче {} за {}—{} не создан: нет запусков",
                        taskId, effectiveFrom, effectiveTo);
                return null;
            }
            SummaryRecord summary = runner.summarize(task, runs, effectiveFrom, effectiveTo,
                    UUID.randomUUID().toString());
            Map<String, Object> saveArguments = new LinkedHashMap<>();
            saveArguments.put("taskId", summary.taskId());
            saveArguments.put("taskName", summary.taskName());
            saveArguments.put("summaryId", summary.summaryId());
            saveArguments.put("from", summary.from().toString());
            saveArguments.put("to", summary.to().toString());
            saveArguments.put("runIds", summary.runIds());
            saveArguments.put("content", summary.content());
            saveArguments.put("model", summary.model());
            Map<String, Object> saveResult = mcp.call("save_summary", saveArguments);
            ensureMcpOk("save_summary", saveResult);
            update(taskId, existing -> existing.withReportSaved(summary.summaryId(), clock.instant()));
            log.info("LLM-отчёт {} сохранён: task={} runs={} runIds={}",
                    summary.summaryId(), taskId, runs.size(), summary.runIds());
            return summary;
        } catch (RuntimeException error) {
            String message = error.getMessage() == null ? error.getClass().getSimpleName() : error.getMessage();
            update(taskId, existing -> existing.withLastError("Отчёт: " + message, clock.instant()));
            throw error;
        } finally {
            lock.unlock();
        }
    }

    public List<ScheduledTask> tasks() {
        return tasks.values().stream()
                .sorted(Comparator.comparing(ScheduledTask::createdAt).thenComparing(ScheduledTask::id))
                .toList();
    }

    public ScheduledTask task(String taskId) {
        return requireTask(taskId);
    }

    public Map<String, Object> status() {
        List<ScheduledTask> all = tasks();
        Instant next = all.stream()
                .map(ScheduledTask::nextRunAt)
                .filter(java.util.Objects::nonNull)
                .min(Comparator.naturalOrder())
                .orElse(null);
        Map<String, Object> view = new LinkedHashMap<>();
        view.put("enabled", properties.isEnabled());
        view.put("started", started.get());
        view.put("shuttingDown", shuttingDown);
        view.put("poolSize", properties.getPoolSize());
        view.put("taskCount", all.size());
        view.put("enabledTasks", all.stream().filter(ScheduledTask::enabled).count());
        view.put("runningTasks", all.stream().filter(task -> task.status() == TaskStatus.RUNNING).count());
        view.put("errorTasks", all.stream().filter(task -> task.status() == TaskStatus.ERROR).count());
        view.put("runCount", all.stream().mapToInt(ScheduledTask::runCount).sum());
        view.put("errorCount", all.stream().mapToInt(ScheduledTask::errorCount).sum());
        view.put("overlapSkips", all.stream().mapToInt(ScheduledTask::overlapSkips).sum());
        view.put("nextRunAt", next == null ? null : next.toString());
        view.put("mcpAvailable", mcp.available());
        view.put("mcpTools", mcp.toolNames());
        view.put("lastSchedulerError", lastSchedulerError);
        view.put("dir", properties.getDir());
        return view;
    }

    /**
     * Останавливаем планировщик раньше MCP-shutdown-coordinator: иначе
     * текущий запуск мог бы обратиться к уже закрытому MCP-клиенту.
     */
    @EventListener(org.springframework.context.event.ContextClosedEvent.class)
    @Order(Ordered.HIGHEST_PRECEDENCE)
    public void onContextClosed() {
        shutdown();
    }

    @PreDestroy
    public void shutdown() {
        synchronized (monitor) {
            if (shuttingDown) {
                return;
            }
            shuttingDown = true;
            started.set(false);
            runFutures.values().forEach(future -> future.cancel(false));
            reportFutures.values().forEach(future -> future.cancel(false));
            runFutures.clear();
            reportFutures.clear();
            try {
                persistLocked();
            } catch (RuntimeException error) {
                log.warn("Не удалось сохранить задачи при shutdown: {}", error.getMessage());
            }
        }
        try {
            pool.shutdown();
        } catch (RuntimeException error) {
            log.warn("Ошибка shutdown пула планировщика: {}", error.getMessage());
        }
        log.info("Планировщик Day 18 остановлен");
    }

    public boolean started() {
        return started.get();
    }

    public boolean shuttingDown() {
        return shuttingDown;
    }

    // ------------------------------------------------------------------ scheduler internals

    private void scheduleLocked(ScheduledTask task) {
        cancel(task.id(), runFutures);
        cancel(task.id(), reportFutures);
        if (!task.enabled() || !started.get() || shuttingDown) {
            return;
        }
        Trigger trigger = triggerFor(task);
        Instant next = trigger.nextExecution(new SimpleTriggerContext());
        tasks.put(task.id(), task.withNextRunAt(next));
        try {
            ScheduledFuture<?> future = pool.schedule(() -> scheduledFire(task.id()), trigger);
            runFutures.put(task.id(), future);
        } catch (RuntimeException error) {
            lastSchedulerError = "Не удалось запланировать " + task.id() + ": " + error.getMessage();
            tasks.put(task.id(), task.withLastError(lastSchedulerError, clock.instant()));
            log.error(lastSchedulerError);
        }
        if (task.reportEnabled() && task.reportCron() != null && !task.reportCron().isBlank()) {
            try {
                Trigger reportTrigger = new CronTrigger(task.reportCron(),
                        ZoneId.of(task.reportTimeZone()));
                ScheduledFuture<?> future = pool.schedule(() -> scheduledReport(task.id()), reportTrigger);
                reportFutures.put(task.id(), future);
            } catch (RuntimeException error) {
                lastSchedulerError = "Не удалось запланировать отчёт " + task.id() + ": " + error.getMessage();
                log.error(lastSchedulerError);
            }
        }
    }

    private void scheduledFire(String taskId) {
        if (shuttingDown) {
            return;
        }
        try {
            runOnce(taskId, UUID.randomUUID().toString(), "scheduled");
        } catch (RuntimeException error) {
            log.warn("Фоновый запуск задачи {} завершился ошибкой: {}", taskId, error.getMessage());
        } finally {
            refreshNextRun(taskId);
        }
    }

    private void scheduledReport(String taskId) {
        if (shuttingDown) {
            return;
        }
        try {
            runReport(taskId, null, null);
        } catch (RuntimeException error) {
            log.warn("Фоновый отчёт по задаче {} завершился ошибкой: {}", taskId, error.getMessage());
        }
    }

    private void refreshNextRun(String taskId) {
        synchronized (monitor) {
            ScheduledTask task = tasks.get(taskId);
            if (task == null) {
                return;
            }
            Instant next = task.enabled() ? nextRunAt(task) : null;
            tasks.put(taskId, task.withNextRunAt(next));
            persistLocked();
        }
    }

    private void markOverlapSkip(String taskId) {
        synchronized (monitor) {
            ScheduledTask task = tasks.get(taskId);
            if (task != null) {
                tasks.put(taskId, task.withOverlapSkip());
                persistLocked();
            }
        }
    }

    private void update(String taskId, java.util.function.UnaryOperator<ScheduledTask> updater) {
        synchronized (monitor) {
            ScheduledTask current = tasks.get(taskId);
            if (current == null) {
                return;
            }
            tasks.put(taskId, updater.apply(current));
            persistLocked();
        }
    }

    private void persistLocked() {
        taskStore.save(tasks.values().stream()
                .sorted(Comparator.comparing(ScheduledTask::createdAt).thenComparing(ScheduledTask::id))
                .toList());
    }

    private ScheduledTask requireTask(String taskId) {
        if (taskId == null || taskId.isBlank()) {
            throw new SchedulerNotFoundException("id задачи обязателен");
        }
        ScheduledTask task = tasks.get(taskId);
        if (task == null) {
            throw new SchedulerNotFoundException("Задача не найдена: " + taskId);
        }
        return task;
    }

    private void cancel(String taskId, ConcurrentMap<String, ScheduledFuture<?>> futures) {
        ScheduledFuture<?> future = futures.remove(taskId);
        if (future != null) {
            future.cancel(false);
        }
    }

    private Trigger triggerFor(ScheduledTask task) {
        return switch (task.scheduleType()) {
            case CRON -> new CronTrigger(task.cron(), ZoneId.of(task.timeZone()));
            case FIXED_DELAY -> new Trigger() {
                @Override
                public Instant nextExecution(TriggerContext context) {
                    Instant last = context.lastCompletion();
                    return (last == null ? clock.instant() : last)
                            .plusSeconds(task.fixedDelaySeconds());
                }
            };
            case FIXED_RATE -> new Trigger() {
                @Override
                public Instant nextExecution(TriggerContext context) {
                    Instant last = context.lastActualExecution();
                    if (last == null) {
                        last = context.lastScheduledExecution();
                    }
                    return (last == null ? clock.instant() : last)
                            .plusSeconds(task.fixedRateSeconds());
                }
            };
        };
    }

    private Instant nextRunAt(ScheduledTask task) {
        if (!task.enabled()) {
            return null;
        }
        Trigger trigger = triggerFor(task);
        return trigger.nextExecution(new SimpleTriggerContext());
    }

    private ScheduledTask build(ScheduledTask existing, ScheduledTaskRequest request) {
        if (request == null) {
            throw new SchedulerValidationException("Тело запроса обязательно");
        }
        String prompt = request.prompt() == null ? "" : request.prompt().strip();
        if (prompt.isBlank()) {
            throw new SchedulerValidationException("prompt на человеческом языке обязателен");
        }
        if (prompt.length() > 8000) {
            throw new SchedulerValidationException("prompt не должен превышать 8000 символов");
        }
        String name = request.name() == null ? "" : request.name().strip();
        if (name.length() > 120) {
            throw new SchedulerValidationException("name не должен превышать 120 символов");
        }
        ScheduleType type = ScheduleType.parse(request.scheduleType());
        String timeZone = request.timeZone() == null || request.timeZone().isBlank()
                ? ScheduledTask.DEFAULT_TIME_ZONE : request.timeZone().strip();
        try {
            ZoneId.of(timeZone);
        } catch (RuntimeException error) {
            throw new SchedulerValidationException("Неизвестный timeZone: " + timeZone);
        }
        String cron = request.cron() == null ? "" : request.cron().strip();
        Long delay = request.fixedDelaySeconds();
        Long rate = request.fixedRateSeconds();
        switch (type) {
            case CRON -> {
                if (cron.isBlank()) {
                    throw new SchedulerValidationException("Для CRON обязателен cron");
                }
                if (!CronExpression.isValidExpression(cron)) {
                    throw new SchedulerValidationException("Некорректный cron: " + cron);
                }
            }
            case FIXED_DELAY -> {
                requirePositive(delay, "fixedDelaySeconds");
                cron = "";
            }
            case FIXED_RATE -> {
                requirePositive(rate, "fixedRateSeconds");
                cron = "";
            }
        }
        boolean reportEnabled = request.reportEnabled() != null
                ? request.reportEnabled()
                : request.reportCron() != null && !request.reportCron().isBlank();
        String reportCron = request.reportCron() == null ? "" : request.reportCron().strip();
        String reportTimeZone = request.reportTimeZone() == null || request.reportTimeZone().isBlank()
                ? timeZone : request.reportTimeZone().strip();
        if (reportEnabled) {
            if (reportCron.isBlank()) {
                throw new SchedulerValidationException("Для отчёта обязателен reportCron");
            }
            if (!CronExpression.isValidExpression(reportCron)) {
                throw new SchedulerValidationException("Некорректный reportCron: " + reportCron);
            }
            try {
                ZoneId.of(reportTimeZone);
            } catch (RuntimeException error) {
                throw new SchedulerValidationException("Неизвестный reportTimeZone: " + reportTimeZone);
            }
        }
        boolean enabled = request.enabled() == null || request.enabled();
        Instant now = clock.instant();
        ScheduledTask task = new ScheduledTask(
                existing == null ? UUID.randomUUID().toString() : existing.id(),
                name,
                prompt,
                type,
                cron,
                type == ScheduleType.FIXED_DELAY ? delay : null,
                type == ScheduleType.FIXED_RATE ? rate : null,
                timeZone,
                enabled,
                TaskStatus.IDLE,
                "",
                null,
                existing == null ? null : existing.lastRunAt(),
                existing == null ? null : existing.lastReportAt(),
                existing == null ? "" : existing.lastRunId(),
                existing == null ? "" : existing.lastReportId(),
                existing == null ? 0 : existing.runCount(),
                existing == null ? 0 : existing.errorCount(),
                existing == null ? 0 : existing.overlapSkips(),
                reportEnabled,
                reportCron,
                reportTimeZone,
                existing == null ? now : existing.createdAt(),
                now
        );
        return enabled ? task.withNextRunAt(nextRunAt(task)) : task.withNextRunAt(null);
    }

    private static void requirePositive(Long value, String name) {
        if (value == null || value <= 0 || value > 30L * 24 * 3600) {
            throw new SchedulerValidationException(name + " должен быть положительным и не больше 30 дней");
        }
    }

    private void ensureMcpOk(String tool, Map<String, Object> result) {
        if (result == null || Boolean.FALSE.equals(result.get("ok"))) {
            String error = result == null ? "пустой ответ" : String.valueOf(result.get("error"));
            throw new SchedulerMcpException(tool + " вернул ошибку: " + error);
        }
    }

    @SuppressWarnings("unchecked")
    private List<RunRecord> extractRuns(Map<String, Object> mcpResult) {
        Object structured = mcpResult.get("structuredContent");
        Map<String, Object> data = null;
        if (structured instanceof Map<?, ?> map) {
            data = (Map<String, Object>) map;
        } else {
            Object text = mcpResult.get("result");
            if (text instanceof String string && !string.isBlank()) {
                try {
                    Object parsed = jsonMapper.readValue(string, Map.class);
                    if (parsed instanceof Map<?, ?> map) {
                        data = (Map<String, Object>) map;
                    }
                } catch (RuntimeException error) {
                    throw new SchedulerMcpException("read_run_results вернул не JSON: " + error.getMessage());
                }
            }
        }
        if (data == null) {
            throw new SchedulerMcpException("read_run_results не вернул структурированные данные");
        }
        Object rawRuns = data.get("runs");
        List<RunRecord> runs = new ArrayList<>();
        if (rawRuns instanceof List<?> list) {
            for (Object item : list) {
                if (item == null) {
                    continue;
                }
                try {
                    runs.add(jsonMapper.convertValue(item, RunRecord.class));
                } catch (RuntimeException error) {
                    throw new SchedulerMcpException("Некорректная запись запуска в MCP-ответе: "
                            + error.getMessage());
                }
            }
        }
        return runs;
    }

    /** Результат ручного запуска, который сразу получает API. */
    public record ManualRun(String taskId, String runId, String status) {
    }
}
