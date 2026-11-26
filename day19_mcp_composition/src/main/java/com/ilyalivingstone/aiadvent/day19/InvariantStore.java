package com.ilyalivingstone.aiadvent.day19;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.nio.file.StandardOpenOption;
import java.time.Instant;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;
import tools.jackson.databind.json.JsonMapper;

/**
 * Отдельное от сессий хранилище инвариантов.
 *
 * <p>Данные лежат в {@code invariants.json}, а изменения — в append-only
 * {@code journal.jsonl}. Никакой код диалога, автоизвлечения памяти или профиля
 * не вызывает методы изменения этого хранилища: только явные API-команды.</p>
 */
@Component
public class InvariantStore {

    private static final int MAX_VALUE_LENGTH = 2000;
    private static final int MAX_JOURNAL_LIMIT = 500;

    private final JsonMapper jsonMapper;
    private final Path directory;
    private final Path invariantsFile;
    private final Path journalFile;

    public InvariantStore(JsonMapper jsonMapper,
                          @Value("${app.invariants.dir:data/invariants}") String directory) {
        this.jsonMapper = jsonMapper;
        this.directory = Path.of(directory);
        this.invariantsFile = this.directory.resolve("invariants.json");
        this.journalFile = this.directory.resolve("journal.jsonl");
    }

    public record ChangeCommand(
            String id,
            Integer expectedVersion,
            String value,
            Boolean active,
            String source,
            String note
    ) {
    }

    public record ChangeResult(Invariant invariant, InvariantChange change) {
    }

    public record ResetResult(List<Invariant> invariants, List<InvariantChange> changes) {
    }

    private record Seed(InvariantType type, String title, String value, boolean active) {
    }

    /**
     * Начальные инварианты проекта. Один инвариант намеренно неактивен,
     * чтобы активацию можно было проверить явной командой.
     */
    public static List<Invariant> seeds() {
        Instant now = Instant.now();
        Map<String, Seed> seeds = seedDefinitions();
        List<Invariant> result = new ArrayList<>();
        seeds.forEach((id, seed) -> result.add(new Invariant(
                id, seed.type(), seed.title(), seed.value(), seed.active(), 1, now, now, "SEED"
        )));
        return List.copyOf(result);
    }

    private static Map<String, Seed> seedDefinitions() {
        Map<String, Seed> seeds = new LinkedHashMap<>();
        seeds.put("inv-architecture-monolith", new Seed(
                InvariantType.ARCHITECTURE,
                "Архитектура приложения",
                "Монолитное приложение на Spring Boot; без микросервисов, Kubernetes и брокеров сообщений",
                true
        ));
        seeds.put("inv-stack-java", new Seed(
                InvariantType.TECH_STACK,
                "Технологический стек",
                "Java 21 и Spring Boot; фронтенд — ванильные HTML/CSS/JS; смена языка и backend-фреймворка запрещена",
                true
        ));
        seeds.put("inv-external-api-ban", new Seed(
                InvariantType.EXTERNAL_API,
                "Внешние API запрещены",
                "Запрещено использовать внешние API, облачные LLM-сервисы и сторонние платные интеграции; только локальный код и детерминированные инструменты",
                true
        ));
        seeds.put("inv-business-rules", new Seed(
                InvariantType.BUSINESS_RULE,
                "Бизнес-правила проекта",
                "Проект «Колобок»; бюджет не более 300 000 ₽; срок — 15 декабря; только бесплатные библиотеки",
                true
        ));
        seeds.put("inv-deployment-on-prem", new Seed(
                InvariantType.ARCHITECTURE,
                "Развёртывание",
                "Только on-premise сервер без облачной инфраструктуры",
                false
        ));
        return seeds;
    }

    public synchronized List<Invariant> list() {
        return List.copyOf(loadOrSeed());
    }

    public synchronized List<Invariant> active() {
        return loadOrSeed().stream().filter(Invariant::active).toList();
    }

    public synchronized Invariant byId(String id) {
        if (id == null || id.isBlank()) {
            return null;
        }
        return loadOrSeed().stream()
                .filter(invariant -> invariant.id().equals(id.strip()))
                .findFirst()
                .orElse(null);
    }

    /**
     * Явное изменение значения и/или активности. Перед сохранением проверяются
     * id, непустое значение, границы длины и (если передана) ожидаемая версия.
     * Журнал получает oldValue→newValue и oldActive→newActive.
     */
    public synchronized ChangeResult change(ChangeCommand command) {
        if (command == null) {
            throw InvariantException.badRequest("empty-command", null, "Тело команды изменения пустое.");
        }
        if (command.id() == null || command.id().isBlank()) {
            throw InvariantException.badRequest("missing-id", null, "Не указан id инварианта.");
        }
        String id = command.id().strip();
        if (command.expectedVersion() != null && command.expectedVersion() < 1) {
            throw InvariantException.badRequest("invalid-version", id,
                    "Ожидаемая версия должна быть положительным числом.");
        }
        if (command.value() != null && command.value().strip().isEmpty()) {
            throw InvariantException.badRequest("empty-value", id,
                    "Значение инварианта не может быть пустым. Чтобы отключить правило, используйте active=false.");
        }
        if (command.value() != null && command.value().strip().length() > MAX_VALUE_LENGTH) {
            throw InvariantException.badRequest("value-too-long", id,
                    "Значение инварианта длиннее " + MAX_VALUE_LENGTH + " символов.");
        }
        if (command.value() == null && command.active() == null) {
            throw InvariantException.badRequest("no-fields", id,
                    "Нужно передать новое value и/или active.");
        }

        List<Invariant> current = loadOrSeed();
        Invariant existing = current.stream()
                .filter(invariant -> invariant.id().equals(id))
                .findFirst()
                .orElseThrow(() -> InvariantException.notFound(id));
        if (command.expectedVersion() != null && command.expectedVersion() != existing.version()) {
            throw InvariantException.versionConflict(id, command.expectedVersion(), existing.version());
        }

        String newValue = command.value() == null ? existing.value() : command.value().strip();
        boolean newActive = command.active() == null ? existing.active() : command.active();
        boolean valueChanged = !newValue.equals(existing.value());
        boolean activeChanged = newActive != existing.active();
        if (!valueChanged && !activeChanged) {
            throw InvariantException.noChanges(id);
        }

        String source = normalizeSource(command.source());
        String note = command.note() == null ? "" : command.note().strip();
        if (note.length() > 300) {
            note = note.substring(0, 300);
        }
        Instant now = Instant.now();
        Invariant updated = new Invariant(
                existing.id(), existing.type(), existing.title(), newValue, newActive,
                existing.version() + 1, existing.createdAt(), now, source
        );
        String action = activeChanged && !valueChanged
                ? (newActive ? "ACTIVATE" : "DEACTIVATE")
                : "UPDATE";
        InvariantChange change = new InvariantChange(
                UUID.randomUUID().toString(), now, existing.id(), existing.type(), existing.title(),
                action, existing.value(), updated.value(), existing.active(), updated.active(),
                existing.version(), updated.version(), source, note
        );

        List<Invariant> next = new ArrayList<>(current);
        next.replaceAll(invariant -> invariant.id().equals(id) ? updated : invariant);
        save(next);
        try {
            appendJournal(change);
        } catch (RuntimeException error) {
            save(current);
            throw error;
        }
        return new ChangeResult(updated, change);
    }

    /**
     * Явный сброс к начальным значениям. Версии не уменьшаются (журнал остаётся
     * монотонным), но значения и активность возвращаются к SEED.
     */
    public synchronized ResetResult reset(String source) {
        String normalizedSource = normalizeSource(source == null || source.isBlank() ? "RESET" : source);
        List<Invariant> current = loadOrSeed();
        Map<String, Invariant> currentById = new LinkedHashMap<>();
        current.forEach(invariant -> currentById.put(invariant.id(), invariant));
        Map<String, Seed> seeds = seedDefinitions();
        Instant now = Instant.now();
        List<Invariant> next = new ArrayList<>();
        List<InvariantChange> changes = new ArrayList<>();

        for (Map.Entry<String, Seed> entry : seeds.entrySet()) {
            String id = entry.getKey();
            Seed seed = entry.getValue();
            Invariant existing = currentById.get(id);
            if (existing == null) {
                Invariant created = new Invariant(id, seed.type(), seed.title(), seed.value(),
                        seed.active(), 1, now, now, normalizedSource);
                next.add(created);
                changes.add(new InvariantChange(
                        UUID.randomUUID().toString(), now, id, seed.type(), seed.title(), "RESET",
                        null, seed.value(), null, seed.active(), 0, 1, normalizedSource,
                        "Сброс: инвариант восстановлен из начального набора"
                ));
                continue;
            }
            boolean valueChanged = !seed.value().equals(existing.value());
            boolean activeChanged = seed.active() != existing.active();
            if (!valueChanged && !activeChanged) {
                next.add(existing);
                continue;
            }
            Invariant restored = new Invariant(id, seed.type(), seed.title(), seed.value(),
                    seed.active(), existing.version() + 1, existing.createdAt(), now, normalizedSource);
            next.add(restored);
            changes.add(new InvariantChange(
                    UUID.randomUUID().toString(), now, id, seed.type(), seed.title(), "RESET",
                    existing.value(), restored.value(), existing.active(), restored.active(),
                    existing.version(), restored.version(), normalizedSource,
                    "Сброс к начальному значению явной командой"
            ));
        }
        // Не удаляем неизвестные записи: сброс не является командой удаления.
        current.stream()
                .filter(invariant -> !seeds.containsKey(invariant.id()))
                .forEach(next::add);

        if (changes.isEmpty()) {
            return new ResetResult(List.copyOf(current), List.of());
        }
        save(next);
        try {
            changes.forEach(this::appendJournal);
        } catch (RuntimeException error) {
            save(current);
            throw error;
        }
        return new ResetResult(List.copyOf(next), List.copyOf(changes));
    }

    public synchronized List<InvariantChange> journal(int limit) {
        int effective = clampLimit(limit);
        if (!Files.exists(journalFile)) {
            return List.of();
        }
        try {
            List<String> lines = Files.readAllLines(journalFile, StandardCharsets.UTF_8);
            List<InvariantChange> result = new ArrayList<>();
            for (int i = lines.size() - 1; i >= 0 && result.size() < effective; i--) {
                String line = lines.get(i).strip();
                if (line.isEmpty()) {
                    continue;
                }
                try {
                    result.add(jsonMapper.readValue(line, InvariantChange.class));
                } catch (RuntimeException ignored) {
                    // повреждённая строка аудита не должна ломать API
                }
            }
            return List.copyOf(result);
        } catch (IOException error) {
            throw new IllegalStateException("Не удалось прочитать журнал инвариантов", error);
        }
    }

    public synchronized int clearJournal() {
        int count = journalSize();
        try {
            if (Files.exists(journalFile)) {
                Files.writeString(journalFile, "", StandardCharsets.UTF_8);
            }
        } catch (IOException error) {
            throw new IllegalStateException("Не удалось очистить журнал инвариантов", error);
        }
        return count;
    }

    public synchronized int journalSize() {
        if (!Files.exists(journalFile)) {
            return 0;
        }
        try {
            return (int) Files.readAllLines(journalFile, StandardCharsets.UTF_8).stream()
                    .filter(line -> !line.isBlank())
                    .count();
        } catch (IOException error) {
            return 0;
        }
    }

    public synchronized Map<String, Object> storageInfo() {
        Map<String, Object> info = new LinkedHashMap<>();
        info.put("directory", directory.toAbsolutePath().toString());
        info.put("invariantsFile", invariantsFile.toAbsolutePath().toString());
        info.put("journalFile", journalFile.toAbsolutePath().toString());
        info.put("journalEntries", journalSize());
        info.put("invariantsExist", Files.exists(invariantsFile));
        return info;
    }

    /** Только для тестов и диагностики: путь к JSON-хранилищу инвариантов. */
    public Path invariantsFile() {
        return invariantsFile;
    }

    /** Только для тестов и диагностики: путь к append-only журналу. */
    public Path journalFile() {
        return journalFile;
    }

    private int clampLimit(int limit) {
        if (limit <= 0) {
            return 50;
        }
        return Math.min(limit, MAX_JOURNAL_LIMIT);
    }

    private String normalizeSource(String source) {
        if (source == null || source.isBlank()) {
            return "API";
        }
        String normalized = source.strip();
        return normalized.length() > 60 ? normalized.substring(0, 60) : normalized;
    }

    private List<Invariant> loadOrSeed() {
        if (!Files.exists(invariantsFile)) {
            List<Invariant> seed = seeds();
            save(seed);
            return new ArrayList<>(seed);
        }
        try {
            var type = jsonMapper.getTypeFactory()
                    .constructCollectionType(ArrayList.class, Invariant.class);
            List<Invariant> loaded = jsonMapper.readValue(Files.readString(invariantsFile), type);
            if (loaded == null || loaded.isEmpty()) {
                // Пустой файл — не повод терять инварианты: восстанавливаем начальный набор.
                List<Invariant> seed = seeds();
                save(seed);
                return new ArrayList<>(seed);
            }
            Set<String> unique = new java.util.HashSet<>();
            for (Invariant invariant : loaded) {
                if (!unique.add(invariant.id())) {
                    throw new IllegalStateException("Дублирующийся id инварианта: " + invariant.id());
                }
            }
            return new ArrayList<>(loaded);
        } catch (IOException error) {
            throw new IllegalStateException("Не удалось прочитать инварианты", error);
        }
    }

    private void save(List<Invariant> invariants) {
        try {
            Files.createDirectories(directory);
            Path temp = directory.resolve("invariants.json.tmp");
            Files.writeString(temp, jsonMapper.writeValueAsString(invariants), StandardCharsets.UTF_8);
            try {
                Files.move(temp, invariantsFile, StandardCopyOption.REPLACE_EXISTING,
                        StandardCopyOption.ATOMIC_MOVE);
            } catch (IOException atomicFailure) {
                Files.move(temp, invariantsFile, StandardCopyOption.REPLACE_EXISTING);
            }
        } catch (IOException error) {
            throw new IllegalStateException("Не удалось сохранить инварианты", error);
        }
    }

    private void appendJournal(InvariantChange change) {
        try {
            Files.createDirectories(directory);
            Files.writeString(journalFile, jsonMapper.writeValueAsString(change) + System.lineSeparator(),
                    StandardCharsets.UTF_8, StandardOpenOption.CREATE, StandardOpenOption.APPEND);
        } catch (IOException error) {
            throw new IllegalStateException("Не удалось записать журнал инвариантов", error);
        }
    }
}
