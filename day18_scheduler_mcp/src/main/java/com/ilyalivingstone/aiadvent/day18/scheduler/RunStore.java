package com.ilyalivingstone.aiadvent.day18.scheduler;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;
import tools.jackson.databind.json.JsonMapper;

/**
 * Постоянное хранилище запусков: один атомарно записанный JSON-файл на запуск.
 *
 * <p>Каталог {@code data/scheduler/runs} — источник истины для API запусков и
 * mock API, который читают MCP-инструменты {@code read_run_results}. Файл
 * содержит runId, taskId, timestamp, status, result и полный toolTrace.</p>
 */
@Component
public class RunStore {

    private static final Logger log = LoggerFactory.getLogger(RunStore.class);

    private final JsonMapper jsonMapper;
    private final Path directory;
    private final Object lock = new Object();

    public RunStore(JsonMapper jsonMapper,
                    @Value("${app.scheduler.dir:data/scheduler}") String directory) {
        this.jsonMapper = jsonMapper;
        this.directory = Path.of(directory).resolve("runs");
    }

    public RunRecord save(RunRecord run) {
        synchronized (lock) {
            try {
                Files.createDirectories(directory);
                String fileName = "run-" + String.format("%019d", run.timestamp().toEpochMilli())
                        + "-" + safeName(run.runId()) + ".json";
                Path target = directory.resolve(fileName);
                Path temp = Files.createTempFile(directory, "run-", ".json.tmp");
                Files.writeString(temp, jsonMapper.writerWithDefaultPrettyPrinter().writeValueAsString(run),
                        StandardCharsets.UTF_8);
                Files.move(temp, target,
                        StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING);
                return run;
            } catch (IOException error) {
                throw new IllegalStateException("Не удалось сохранить запуск " + run.runId()
                        + ": " + error.getMessage(), error);
            }
        }
    }

    public Optional<RunRecord> find(String runId) {
        if (runId == null || runId.isBlank()) {
            return Optional.empty();
        }
        return all().stream().filter(run -> runId.equals(run.runId())).findFirst();
    }

    /** Все запуски в хронологическом порядке (старые → новые). */
    public List<RunRecord> all() {
        synchronized (lock) {
            if (!Files.isDirectory(directory)) {
                return List.of();
            }
            List<RunRecord> runs = new ArrayList<>();
            try (var files = Files.list(directory)) {
                files.filter(path -> path.getFileName().toString().endsWith(".json"))
                        .sorted()
                        .forEach(path -> {
                            try {
                                RunRecord run = jsonMapper.readValue(
                                        Files.readString(path, StandardCharsets.UTF_8), RunRecord.class);
                                if (run != null) {
                                    runs.add(run);
                                }
                            } catch (IOException | RuntimeException error) {
                                log.warn("Пропускаю повреждённый файл запуска {}: {}", path, error.getMessage());
                            }
                        });
            } catch (IOException error) {
                throw new IllegalStateException("Не удалось прочитать запуски: " + error.getMessage(), error);
            }
            runs.sort(Comparator.comparing(RunRecord::timestamp)
                    .thenComparing(RunRecord::runId));
            return List.copyOf(runs);
        }
    }

    /**
     * Запуски за период. Границы включительно/исключительно: {@code from <= t <= to}.
     * Сортировка по timestamp возрастанию — отчёт получает полную хронологию.
     */
    public List<RunRecord> query(String taskId, Instant from, Instant to, RunStatus status, Integer limit) {
        List<RunRecord> filtered = new ArrayList<>();
        for (RunRecord run : all()) {
            if (taskId != null && !taskId.isBlank() && !taskId.equals(run.taskId())) {
                continue;
            }
            if (status != null && status != run.status()) {
                continue;
            }
            if (from != null && run.timestamp().isBefore(from)) {
                continue;
            }
            if (to != null && run.timestamp().isAfter(to)) {
                continue;
            }
            filtered.add(run);
        }
        int max = limit == null || limit <= 0 ? 500 : Math.min(limit, 5000);
        if (filtered.size() > max) {
            filtered = new ArrayList<>(filtered.subList(filtered.size() - max, filtered.size()));
        }
        return List.copyOf(filtered);
    }

    public Map<String, Object> stats() {
        List<RunRecord> runs = all();
        Map<String, Long> byStatus = new LinkedHashMap<>();
        for (RunStatus status : RunStatus.values()) {
            byStatus.put(status.name(), runs.stream().filter(run -> run.status() == status).count());
        }
        Map<String, Object> view = new LinkedHashMap<>();
        view.put("total", runs.size());
        view.put("byStatus", byStatus);
        view.put("lastRunAt", runs.isEmpty() ? null : runs.get(runs.size() - 1).timestamp().toString());
        return view;
    }

    public int clearAll() {
        synchronized (lock) {
            if (!Files.isDirectory(directory)) return 0;
            int count = 0;
            try (var files = Files.list(directory)) {
                for (Path path : files.toList()) {
                    String name = path.getFileName().toString();
                    if (name.endsWith(".json") || name.endsWith(".tmp")) {
                        Files.deleteIfExists(path);
                        if (name.endsWith(".json")) count++;
                    }
                }
            } catch (IOException error) {
                throw new IllegalStateException("Не удалось очистить журнал запусков", error);
            }
            return count;
        }
    }

    public int deleteByTaskIds(java.util.Set<String> taskIds) {
        if (taskIds == null || taskIds.isEmpty()) return 0;
        synchronized (lock) {
            int count = 0;
            try (var files = Files.list(directory)) {
                for (Path path : files.toList()) {
                    if (!path.getFileName().toString().endsWith(".json")) continue;
                    try {
                        RunRecord run = jsonMapper.readValue(Files.readString(path, StandardCharsets.UTF_8),
                                RunRecord.class);
                        if (taskIds.contains(run.taskId())) {
                            Files.deleteIfExists(path);
                            count++;
                        }
                    } catch (RuntimeException ignored) {
                    }
                }
            } catch (IOException error) {
                throw new IllegalStateException("Не удалось удалить запуски сессии", error);
            }
            return count;
        }
    }

    public Path directory() {
        return directory;
    }

    private static String safeName(String runId) {
        return runId.replaceAll("[^A-Za-z0-9._-]", "_");
    }
}
