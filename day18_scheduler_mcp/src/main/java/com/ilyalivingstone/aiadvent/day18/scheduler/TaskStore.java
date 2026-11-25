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
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;
import tools.jackson.databind.json.JsonMapper;

/**
 * Постоянное хранилище конфигурации фоновых задач ({@code tasks.json}).
 *
 * <p>Запись атомарная: сначала временный файл в том же каталоге, затем
 * {@link StandardCopyOption#ATOMIC_MOVE}. Поэтому падение процесса не оставляет
 *недописанный JSON, а расписание после рестарта восстанавливается из
 * последней успешной версии.</p>
 */
@Component
public class TaskStore {

    private static final Logger log = LoggerFactory.getLogger(TaskStore.class);

    private final JsonMapper jsonMapper;
    private final Path directory;
    private final Path tasksFile;
    private final Object lock = new Object();

    public TaskStore(JsonMapper jsonMapper,
                     @Value("${app.scheduler.dir:data/scheduler}") String directory) {
        this.jsonMapper = jsonMapper;
        this.directory = Path.of(directory);
        this.tasksFile = this.directory.resolve("tasks.json");
    }

    public List<ScheduledTask> load() {
        synchronized (lock) {
            if (!Files.exists(tasksFile)) {
                return List.of();
            }
            try {
                String json = Files.readString(tasksFile, StandardCharsets.UTF_8);
                if (json.isBlank()) {
                    return List.of();
                }
                var type = jsonMapper.getTypeFactory()
                        .constructCollectionType(ArrayList.class, ScheduledTask.class);
                List<ScheduledTask> loaded = jsonMapper.readValue(json, type);
                return loaded == null ? List.of() : List.copyOf(loaded);
            } catch (IOException | RuntimeException error) {
                log.error("Не удалось прочитать {}: {}", tasksFile, error.getMessage());
                throw new IllegalStateException("Не удалось прочитать расписание задач: " + error.getMessage(), error);
            }
        }
    }

    public void save(List<ScheduledTask> tasks) {
        synchronized (lock) {
            try {
                Files.createDirectories(directory);
                String json = jsonMapper.writerWithDefaultPrettyPrinter()
                        .writeValueAsString(tasks == null ? List.of() : tasks);
                Path temp = Files.createTempFile(directory, "tasks-", ".json.tmp");
                Files.writeString(temp, json, StandardCharsets.UTF_8);
                Files.move(temp, tasksFile,
                        StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING);
            } catch (IOException error) {
                throw new IllegalStateException("Не удалось сохранить расписание задач: " + error.getMessage(), error);
            }
        }
    }

    public Path file() {
        return tasksFile;
    }

    public Path directory() {
        return directory;
    }
}
