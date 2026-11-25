package com.ilyalivingstone.aiadvent.day18.scheduler;

import com.ilyalivingstone.aiadvent.day18.SecretRedactor;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardOpenOption;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;
import tools.jackson.databind.json.JsonMapper;

/** Отдельный append-only журнал UI: не входит в контекст модели и не смешивается с сессиями. */
@Component
public class SchedulerChatJournal {

    private final JsonMapper jsonMapper;
    private final Path file;
    private long nextId;

    public SchedulerChatJournal(JsonMapper jsonMapper,
                                @Value("${app.scheduler.dir:data/scheduler}") String directory) {
        this.jsonMapper = jsonMapper;
        this.file = Path.of(directory).resolve("chat-events.jsonl");
        this.nextId = readLatestId() + 1;
    }

    public synchronized SchedulerChatEvent record(String type, String taskId, String runId,
                                                   Integer round, Object payload) {
        SchedulerChatEvent event = new SchedulerChatEvent(nextId++, Instant.now(), type,
                taskId == null ? "" : taskId, runId == null ? "" : runId, round,
                SecretRedactor.redact(payload));
        try {
            Files.createDirectories(file.getParent());
            Files.writeString(file, jsonMapper.writeValueAsString(event) + System.lineSeparator(),
                    StandardCharsets.UTF_8, StandardOpenOption.CREATE, StandardOpenOption.APPEND);
        } catch (IOException error) {
            throw new IllegalStateException("Не удалось записать событие фонового чата", error);
        }
        return event;
    }

    public synchronized List<SchedulerChatEvent> after(long after, int limit) {
        return after(after, limit, null);
    }

    public synchronized List<SchedulerChatEvent> after(long after, int limit, java.util.Set<String> allowedTaskIds) {
        if (!Files.exists(file) || limit <= 0) return List.of();
        List<SchedulerChatEvent> result = new ArrayList<>();
        try {
            for (String line : Files.readAllLines(file, StandardCharsets.UTF_8)) {
                if (line.isBlank()) continue;
                try {
                    SchedulerChatEvent event = jsonMapper.readValue(line, SchedulerChatEvent.class);
                    if (event.id() > after && (allowedTaskIds == null || allowedTaskIds.contains(event.taskId()))) {
                        result.add(event);
                    }
                } catch (RuntimeException ignored) {
                    // Одна повреждённая строка не ломает живую ленту.
                }
            }
        } catch (IOException error) {
            throw new IllegalStateException("Не удалось прочитать события фонового чата", error);
        }
        int from = Math.max(0, result.size() - Math.min(limit, 500));
        return List.copyOf(result.subList(from, result.size()));
    }

    /** Очищает ленту, оставляя одно служебное событие с монотонным id. */
    public synchronized SchedulerChatEvent clear(String taskId) {
        int count = after(0, 500).size();
        try {
            Files.createDirectories(file.getParent());
            Files.writeString(file, "", StandardCharsets.UTF_8);
        } catch (IOException error) {
            throw new IllegalStateException("Не удалось очистить live-ленту планировщика", error);
        }
        return record("journal_reset", taskId, "", null,
                java.util.Map.of("cleared", count, "message", "Журналы планировщика очищены"));
    }

    public synchronized SchedulerChatEvent deleteScopedAndReset(java.util.Set<String> taskIds, String sessionId) {
        int removed = deleteByTaskIds(taskIds);
        return record("journal_reset", "", "", null,
                java.util.Map.of("cleared", removed, "sessionId", sessionId == null ? "" : sessionId,
                        "message", "Журналы планировщика сессии очищены"));
    }

    public synchronized int deleteByTaskIds(java.util.Set<String> taskIds) {
        if (taskIds == null || taskIds.isEmpty() || !Files.exists(file)) return 0;
        try {
            List<String> kept = new ArrayList<>();
            int removed = 0;
            for (String line : Files.readAllLines(file, StandardCharsets.UTF_8)) {
                if (line.isBlank()) continue;
                try {
                    SchedulerChatEvent event = jsonMapper.readValue(line, SchedulerChatEvent.class);
                    if (taskIds.contains(event.taskId())) removed++;
                    else kept.add(line);
                } catch (RuntimeException ignored) {
                    kept.add(line);
                }
            }
            Files.writeString(file, kept.isEmpty() ? "" : String.join(System.lineSeparator(), kept)
                    + System.lineSeparator(), StandardCharsets.UTF_8);
            return removed;
        } catch (IOException error) {
            throw new IllegalStateException("Не удалось удалить live-события сессии", error);
        }
    }

    public synchronized long latestId() {
        return nextId - 1;
    }

    private long readLatestId() {
        if (!Files.exists(file)) return 0;
        try {
            long latest = 0;
            for (String line : Files.readAllLines(file, StandardCharsets.UTF_8)) {
                if (line.isBlank()) continue;
                try {
                    latest = Math.max(latest, jsonMapper.readValue(line, SchedulerChatEvent.class).id());
                } catch (RuntimeException ignored) {
                }
            }
            return latest;
        } catch (IOException error) {
            return 0;
        }
    }
}
