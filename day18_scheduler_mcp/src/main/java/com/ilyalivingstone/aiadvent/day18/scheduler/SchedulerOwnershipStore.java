package com.ilyalivingstone.aiadvent.day18.scheduler;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;
import tools.jackson.databind.json.JsonMapper;

/** Привязка задач планировщика к сессии; запуски/отчёты наследуют владельца задачи. */
@Component
public class SchedulerOwnershipStore {

    private final JsonMapper jsonMapper;
    private final Path file;
    private final Object lock = new Object();
    private final Map<String, String> owners = new LinkedHashMap<>();

    public SchedulerOwnershipStore(JsonMapper jsonMapper,
                                   @Value("${app.scheduler.dir:data/scheduler}") String directory) {
        this.jsonMapper = jsonMapper;
        this.file = Path.of(directory).resolve("session-ownership.json");
        load();
    }

    public synchronized void assign(String taskId, String sessionId) {
        if (taskId == null || taskId.isBlank()) return;
        if (sessionId == null || sessionId.isBlank()) owners.remove(taskId);
        else owners.put(taskId, sessionId);
        persist();
    }

    public synchronized String sessionOf(String taskId) {
        return owners.getOrDefault(taskId, "");
    }

    public synchronized List<String> taskIds(String sessionId) {
        if (sessionId == null || sessionId.isBlank()) return List.of();
        return owners.entrySet().stream().filter(e -> sessionId.equals(e.getValue()))
                .map(Map.Entry::getKey).toList();
    }

    public synchronized void removeTask(String taskId) {
        if (owners.remove(taskId) != null) persist();
    }

    public synchronized void removeSession(String sessionId) {
        if (sessionId == null || sessionId.isBlank()) return;
        if (owners.values().removeIf(sessionId::equals)) persist();
    }

    private void load() {
        if (!Files.exists(file)) return;
        try {
            Map<?, ?> raw = jsonMapper.readValue(Files.readString(file, StandardCharsets.UTF_8), Map.class);
            for (Map.Entry<?, ?> entry : raw.entrySet()) {
                String key = String.valueOf(entry.getKey());
                String value = String.valueOf(entry.getValue());
                if (!key.isBlank() && !value.isBlank()) owners.put(key, value);
            }
        } catch (IOException | RuntimeException ignored) {
            // Повреждённый ownership-файл не должен валить старт приложения.
        }
    }

    private void persist() {
        try {
            Files.createDirectories(file.getParent());
            Path temp = Files.createTempFile(file.getParent(), "ownership-", ".tmp");
            Files.writeString(temp, jsonMapper.writerWithDefaultPrettyPrinter().writeValueAsString(owners),
                    StandardCharsets.UTF_8);
            Files.move(temp, file, StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING);
        } catch (IOException error) {
            throw new IllegalStateException("Не удалось сохранить привязку задач к сессиям", error);
        }
    }
}
