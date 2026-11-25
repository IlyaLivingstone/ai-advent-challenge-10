package com.ilyalivingstone.aiadvent.day18.scheduler;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.Optional;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;
import tools.jackson.databind.json.JsonMapper;

/**
 * Постоянное хранилище LLM-отчётов: один атомарный JSON-файл на отчёт.
 * В отчёте всегда сохраняется полный перечень runIds, по которым он построен.
 */
@Component
public class SummaryStore {

    private static final Logger log = LoggerFactory.getLogger(SummaryStore.class);

    private final JsonMapper jsonMapper;
    private final Path directory;
    private final Object lock = new Object();

    public SummaryStore(JsonMapper jsonMapper,
                        @Value("${app.scheduler.dir:data/scheduler}") String directory) {
        this.jsonMapper = jsonMapper;
        this.directory = Path.of(directory).resolve("summaries");
    }

    public SummaryRecord save(SummaryRecord summary) {
        synchronized (lock) {
            try {
                Files.createDirectories(directory);
                String fileName = "summary-" + String.format("%019d", summary.createdAt().toEpochMilli())
                        + "-" + safeName(summary.summaryId()) + ".json";
                Path target = directory.resolve(fileName);
                Path temp = Files.createTempFile(directory, "summary-", ".json.tmp");
                Files.writeString(temp, jsonMapper.writerWithDefaultPrettyPrinter().writeValueAsString(summary),
                        StandardCharsets.UTF_8);
                Files.move(temp, target,
                        StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING);
                return summary;
            } catch (IOException error) {
                throw new IllegalStateException("Не удалось сохранить отчёт " + summary.summaryId()
                        + ": " + error.getMessage(), error);
            }
        }
    }

    public Optional<SummaryRecord> find(String summaryId) {
        if (summaryId == null || summaryId.isBlank()) {
            return Optional.empty();
        }
        return all().stream().filter(summary -> summaryId.equals(summary.summaryId())).findFirst();
    }

    /** Все отчёты в хронологическом порядке (старые → новые). */
    public List<SummaryRecord> all() {
        synchronized (lock) {
            if (!Files.isDirectory(directory)) {
                return List.of();
            }
            List<SummaryRecord> summaries = new ArrayList<>();
            try (var files = Files.list(directory)) {
                files.filter(path -> path.getFileName().toString().endsWith(".json"))
                        .sorted()
                        .forEach(path -> {
                            try {
                                SummaryRecord summary = jsonMapper.readValue(
                                        Files.readString(path, StandardCharsets.UTF_8), SummaryRecord.class);
                                if (summary != null) {
                                    summaries.add(summary);
                                }
                            } catch (IOException | RuntimeException error) {
                                log.warn("Пропускаю повреждённый файл отчёта {}: {}", path, error.getMessage());
                            }
                        });
            } catch (IOException error) {
                throw new IllegalStateException("Не удалось прочитать отчёты: " + error.getMessage(), error);
            }
            summaries.sort(Comparator.comparing(SummaryRecord::createdAt)
                    .thenComparing(SummaryRecord::summaryId));
            return List.copyOf(summaries);
        }
    }

    public List<SummaryRecord> query(String taskId, Instant from, Instant to, Integer limit) {
        List<SummaryRecord> filtered = new ArrayList<>();
        for (SummaryRecord summary : all()) {
            if (taskId != null && !taskId.isBlank() && !taskId.equals(summary.taskId())) {
                continue;
            }
            if (from != null && summary.createdAt().isBefore(from)) {
                continue;
            }
            if (to != null && summary.createdAt().isAfter(to)) {
                continue;
            }
            filtered.add(summary);
        }
        int max = limit == null || limit <= 0 ? 100 : Math.min(limit, 1000);
        if (filtered.size() > max) {
            filtered = new ArrayList<>(filtered.subList(filtered.size() - max, filtered.size()));
        }
        return List.copyOf(filtered);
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
                throw new IllegalStateException("Не удалось очистить журнал отчётов", error);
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
                        SummaryRecord summary = jsonMapper.readValue(
                                Files.readString(path, StandardCharsets.UTF_8), SummaryRecord.class);
                        if (taskIds.contains(summary.taskId())) {
                            Files.deleteIfExists(path);
                            count++;
                        }
                    } catch (RuntimeException ignored) {
                    }
                }
            } catch (IOException error) {
                throw new IllegalStateException("Не удалось удалить отчёты сессии", error);
            }
            return count;
        }
    }

    public Path directory() {
        return directory;
    }

    private static String safeName(String summaryId) {
        return summaryId.replaceAll("[^A-Za-z0-9._-]", "_");
    }
}
