package com.ilyalivingstone.aiadvent.day15;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardOpenOption;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;
import tools.jackson.databind.json.JsonMapper;

/**
 * Append-only аудит кодовых проверок ответа. Позволяет через API увидеть,
 * какие ответы были заблокированы и какие инварианты сработали.
 */
@Component
public class InvariantCheckStore {

    private final JsonMapper jsonMapper;
    private final Path file;
    private final int maxEntries;

    public InvariantCheckStore(
            JsonMapper jsonMapper,
            @Value("${app.invariants.dir:data/invariants}") String directory,
            @Value("${app.invariants.checks-limit:200}") int maxEntries
    ) {
        this.jsonMapper = jsonMapper;
        this.file = Path.of(directory).resolve("checks.jsonl");
        this.maxEntries = Math.max(20, maxEntries);
    }

    public synchronized InvariantCheck record(String sessionId, String phase, GuardResult result) {
        InvariantCheck check = new InvariantCheck(
                UUID.randomUUID().toString(),
                result.checkedAt() == null ? Instant.now() : result.checkedAt(),
                sessionId == null ? "" : sessionId,
                phase,
                result.passed(),
                result.answer(),
                result.safeAnswer(),
                result.violations()
        );
        append(check);
        return check;
    }

    public synchronized List<InvariantCheck> recent(String sessionId, int limit) {
        int effective = limit <= 0 ? 50 : Math.min(limit, 500);
        if (!Files.exists(file)) {
            return List.of();
        }
        try {
            List<String> lines = Files.readAllLines(file, StandardCharsets.UTF_8);
            List<InvariantCheck> result = new ArrayList<>();
            for (int i = lines.size() - 1; i >= 0 && result.size() < effective; i--) {
                String line = lines.get(i).strip();
                if (line.isEmpty()) {
                    continue;
                }
                try {
                    InvariantCheck check = jsonMapper.readValue(line, InvariantCheck.class);
                    if (sessionId == null || sessionId.isBlank() || sessionId.equals(check.sessionId())) {
                        result.add(check);
                    }
                } catch (RuntimeException ignored) {
                    // повреждённая строка аудита не должна ломать API
                }
            }
            return List.copyOf(result);
        } catch (IOException error) {
            throw new IllegalStateException("Не удалось прочитать аудит проверок инвариантов", error);
        }
    }

    public synchronized long blockedCount(String sessionId) {
        return recent(sessionId, 500).stream().filter(check -> !check.passed()).count();
    }

    public synchronized int clear() {
        int count = count();
        try {
            if (Files.exists(file)) {
                Files.writeString(file, "", StandardCharsets.UTF_8);
            }
        } catch (IOException error) {
            throw new IllegalStateException("Не удалось очистить аудит проверок", error);
        }
        return count;
    }

    public synchronized int count() {
        if (!Files.exists(file)) {
            return 0;
        }
        try {
            return (int) Files.readAllLines(file, StandardCharsets.UTF_8).stream()
                    .filter(line -> !line.isBlank()).count();
        } catch (IOException error) {
            return 0;
        }
    }

    public Path file() {
        return file;
    }

    private void append(InvariantCheck check) {
        try {
            Files.createDirectories(file.getParent());
            Files.writeString(file, jsonMapper.writeValueAsString(check) + System.lineSeparator(),
                    StandardCharsets.UTF_8, StandardOpenOption.CREATE, StandardOpenOption.APPEND);
            compactIfNeeded();
        } catch (IOException error) {
            throw new IllegalStateException("Не удалось записать аудит проверок инвариантов", error);
        }
    }

    private void compactIfNeeded() {
        try {
            if (!Files.exists(file)) {
                return;
            }
            List<String> lines = Files.readAllLines(file, StandardCharsets.UTF_8).stream()
                    .filter(line -> !line.isBlank())
                    .toList();
            if (lines.size() <= maxEntries * 2) {
                return;
            }
            List<String> tail = lines.subList(lines.size() - maxEntries, lines.size());
            Files.writeString(file, String.join(System.lineSeparator(), tail) + System.lineSeparator(),
                    StandardCharsets.UTF_8);
        } catch (IOException ignored) {
            // компакция — обслуживающая операция; аудит уже записан
        }
    }
}
