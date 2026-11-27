package com.ilyalivingstone.aiadvent.day20;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.nio.file.StandardOpenOption;
import java.time.Instant;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;
import tools.jackson.databind.json.JsonMapper;

/**
 * Версионированное хранилище долговременной памяти.
 *
 * <p>Заменяет плоский {@code Map<String,String>} из Дня 14 записями
 * {@link MemoryFact} с каноническим ключом, правилом {@link MemoryPolicy},
 * timestamp, слоем, источником и активностью. Активные факты и append-only журнал
 * лежат отдельно от сессий и профилей:</p>
 *
 * <ul>
 *   <li>{@code long-term-facts.json} — версионированные факты (включая неактивные);</li>
 *   <li>{@code memory-journal.jsonl} — append-only журнал oldValue → newValue;</li>
 *   <li>{@code long-term.json} — старый формат Дня 14, только читается для миграции.</li>
 * </ul>
 *
 * <p>Для REPLACE/DELETE_ON_DONE у канонического ключа остаётся ровно один активный
 * факт: новый timestamp заменяет старый, а запись со старым timestamp отклоняется
 * как {@code STALE} и не может перезаписать более новую. APPEND добавляет значения
 * без дублей. В активный prompt-блок попадают только актуальные значения.</p>
 */
@Component
public class MemoryStore {

    public static final int FORMAT_VERSION = 2;
    private static final int MAX_VALUE_LENGTH = 2000;
    private static final int MAX_REASON_LENGTH = 300;
    private static final int MAX_SOURCE_LENGTH = 60;
    private static final int MAX_JOURNAL_LIMIT = 500;

    private final JsonMapper jsonMapper;
    private final MemoryRuleRegistry registry;
    private final Path directory;
    private final Path factsFile;
    private final Path journalFile;
    private final Path legacyFile;

    public MemoryStore(JsonMapper jsonMapper,
                       MemoryRuleRegistry registry,
                       @Value("${app.memory.dir:data/memory}") String directory) {
        this.jsonMapper = jsonMapper;
        this.registry = registry;
        this.directory = Path.of(directory);
        this.factsFile = this.directory.resolve("long-term-facts.json");
        this.journalFile = this.directory.resolve("memory-journal.jsonl");
        this.legacyFile = this.directory.resolve("long-term.json");
    }

    public record UpsertCommand(
            String key,
            String canonicalKey,
            String value,
            MemoryPolicy policy,
            MemoryScope scope,
            String source,
            String reason,
            Instant timestamp
    ) {
        public static UpsertCommand of(String key, String value, String source, String reason) {
            return new UpsertCommand(key, null, value, null, MemoryScope.LONG_TERM, source, reason, null);
        }
    }

    public record UpsertResult(
            String status,
            MemoryFact fact,
            MemoryFact previous,
            MemoryJournalEntry journal,
            String message
    ) {
        public boolean applied() {
            return "APPLIED".equals(status);
        }
    }

    public record DeleteResult(
            String status,
            List<MemoryFact> removed,
            List<MemoryJournalEntry> journal,
            String message
    ) {
    }

    public record CleanupResult(
            String status,
            List<MemoryFact> deletedFacts,
            List<String> clearedWorkingKeys,
            List<MemoryJournalEntry> journal,
            String reason
    ) {
    }

    private record Applied(
            List<MemoryFact> facts,
            String status,
            MemoryFact fact,
            MemoryFact previous,
            MemoryJournalEntry journal,
            String message,
            boolean factsChanged
    ) {
    }

    public synchronized List<MemoryFact> facts() {
        return List.copyOf(loadOrMigrateOrSeed());
    }

    public synchronized List<MemoryFact> activeFacts() {
        return loadOrMigrateOrSeed().stream().filter(MemoryFact::active).toList();
    }

    /** Активные факты в том виде, в котором они попадают в prompt: один REPLACE на ключ, все APPEND. */
    public synchronized List<MemoryFact> effectiveActiveFacts() {
        List<MemoryFact> active = loadOrMigrateOrSeed().stream()
                .filter(MemoryFact::active)
                .filter(fact -> fact.scope() == MemoryScope.LONG_TERM)
                .toList();
        Map<String, List<MemoryFact>> grouped = groupByCanonicalKey(active);
        List<MemoryFact> result = new ArrayList<>();
        for (Map.Entry<String, List<MemoryFact>> entry : grouped.entrySet()) {
            List<MemoryFact> group = entry.getValue();
            MemoryPolicy policy = group.getFirst().policy();
            if (policy == MemoryPolicy.APPEND) {
                result.addAll(group.stream()
                        .sorted(Comparator.comparing(MemoryFact::createdAt).thenComparing(MemoryFact::id))
                        .toList());
            } else {
                result.add(group.stream()
                        .max(Comparator.comparing(MemoryFact::updatedAt).thenComparing(MemoryFact::id))
                        .orElseThrow());
            }
        }
        return List.copyOf(result);
    }

    /**
     * Представление для существующей панели «Память»: канонический ключ → актуальное
     * значение. Для APPEND значения объединяются, для REPLACE/DELETE_ON_DONE остаётся
     * только последнее — старых значений рядом нет.
     */
    public synchronized Map<String, String> longTerm() {
        Map<String, String> result = new LinkedHashMap<>();
        for (Map.Entry<String, List<MemoryFact>> entry : groupByCanonicalKey(effectiveActiveFacts()).entrySet()) {
            List<MemoryFact> group = entry.getValue();
            if (group.getFirst().policy() == MemoryPolicy.APPEND) {
                result.put(entry.getKey(), String.join(" | ",
                        group.stream().map(MemoryFact::value).toList()));
            } else {
                result.put(entry.getKey(), group.getFirst().value());
            }
        }
        return result;
    }

    /**
     * Активный долговременный prompt-блок. Строится только из актуальных фактов:
     * неактивные и устаревшие значения сюда не попадают.
     */
    public synchronized String promptBlock() {
        List<MemoryFact> active = effectiveActiveFacts();
        if (active.isEmpty()) {
            return "Долговременная память: пусто.";
        }
        Map<String, List<MemoryFact>> grouped = groupByCanonicalKey(active);
        StringBuilder text = new StringBuilder(
                "Долговременная память (типизированные факты, только актуальные значения):\n");
        for (Map.Entry<String, List<MemoryFact>> entry : grouped.entrySet()) {
            List<MemoryFact> group = entry.getValue();
            MemoryPolicy policy = group.getFirst().policy();
            if (policy == MemoryPolicy.APPEND) {
                text.append("- ").append(entry.getKey()).append(" · APPEND · ")
                        .append(group.size()).append(" записей:\n");
                group.forEach(fact -> text.append("  • ").append(fact.value()).append('\n'));
            } else {
                MemoryFact fact = group.getFirst();
                text.append("- ").append(fact.canonicalKey())
                        .append(" · ").append(fact.policy().code())
                        .append(" · обновлено ").append(DateTimeFormatter.ISO_INSTANT.format(fact.updatedAt()))
                        .append(": ").append(fact.value());
                if (fact.policy() == MemoryPolicy.DELETE_ON_DONE) {
                    text.append(" (временно, удаляется при done)");
                }
                text.append('\n');
            }
        }
        text.append("Правила: REPLACE хранит одно актуальное значение; APPEND накапливается без дублей; ")
                .append("DELETE_ON_DONE удаляется при завершении задачи.\n")
                .append("Приоритет изменяемых фактов: для срока, статуса, версии, выбранного подхода и требований ")
                .append("актуальное значение — в этом блоке (действует запись с более поздним timestamp). ")
                .append("Инварианты проекта — это ограничения, а не текущие значения: если в инварианте осталась ")
                .append("устаревшая формулировка срока/статуса/версии/подхода/требований, используй актуальное ")
                .append("значение из версионированной памяти и не нарушай само ограничение.");
        return text.toString();
    }

    /** Основная операция: канонизация ключа и разрешение конфликта выполняются кодом. */
    public synchronized UpsertResult upsert(UpsertCommand command) {
        List<MemoryFact> current = loadOrMigrateOrSeed();
        Applied applied = apply(current, command);
        if (applied.factsChanged()) {
            save(applied.facts());
        }
        if (applied.journal() != null) {
            appendJournal(List.of(applied.journal()));
        }
        return new UpsertResult(applied.status(), applied.fact(), applied.previous(),
                applied.journal(), applied.message());
    }

    /** Извлечённые из диалога факты проходят тот же canonical key / conflict resolution код. */
    public synchronized List<UpsertResult> applyExtracted(Map<String, String> extracted, String source,
                                                          String reason, Instant timestamp) {
        if (extracted == null || extracted.isEmpty()) {
            return List.of();
        }
        Instant base = timestamp == null ? Instant.now() : timestamp;
        List<UpsertResult> results = new ArrayList<>();
        long offset = 0;
        for (Map.Entry<String, String> entry : extracted.entrySet()) {
            if (entry.getKey() == null || entry.getKey().isBlank()
                    || entry.getValue() == null || entry.getValue().isBlank()) {
                continue;
            }
            UpsertResult result = upsert(new UpsertCommand(
                    entry.getKey(), null, entry.getValue(), null, MemoryScope.LONG_TERM,
                    source, reason, base.plusNanos(offset++)
            ));
            results.add(result);
        }
        return List.copyOf(results);
    }

    /** Совместимость с плоским API Дня 14: запись проходит те же правила. */
    public synchronized void put(String key, String value) {
        upsert(UpsertCommand.of(key, value, "API", "явная запись через API"));
    }

    /** Совместимость с плоским API Дня 14: удаление активных фактов по ключу. */
    public synchronized void remove(String key) {
        delete(key, "API", "удаление через API");
    }

    public synchronized void merge(Map<String, String> values) {
        applyExtracted(values, "EXTRACT", "слияние фактов", Instant.now());
    }

    /** Явная очистка долговременной памяти: деактивирует все активные факты и пишет журнал. */
    public synchronized CleanupResult clear(String source, String reason) {
        List<MemoryFact> current = loadOrMigrateOrSeed();
        List<MemoryFact> active = current.stream().filter(MemoryFact::active).toList();
        Instant now = Instant.now();
        String normalizedSource = normalizeSource(source);
        String normalizedReason = normalizeReason(reason == null ? "очистка долговременной памяти" : reason);
        List<MemoryFact> next = new ArrayList<>();
        List<MemoryJournalEntry> entries = new ArrayList<>();
        for (MemoryFact fact : current) {
            if (!fact.active()) {
                next.add(fact);
                continue;
            }
            MemoryFact inactive = fact.withActive(false);
            next.add(inactive);
            entries.add(journal("DELETE", fact.id(), fact.canonicalKey(), fact.policy(), fact.scope(),
                    fact.value(), null, now, normalizedReason, normalizedSource, null));
        }
        if (!active.isEmpty()) {
            entries.add(journal("CLEANUP", null, "*", MemoryPolicy.REPLACE, MemoryScope.LONG_TERM,
                    joinValues(active), null, now, normalizedReason, normalizedSource, null));
            save(next);
            appendJournal(entries);
        }
        return new CleanupResult(active.isEmpty() ? "EMPTY" : "CLEARED",
                List.copyOf(active), List.of(), List.copyOf(entries), normalizedReason);
    }

    /** Явное удаление всех активных фактов по ключу (включая APPEND-историю). */
    public synchronized DeleteResult delete(String key, String source, String reason) {
        if (key == null || key.isBlank()) {
            throw MemoryException.badRequest("missing-key", "Не указан ключ факта памяти.");
        }
        String canonical = registry.canonicalKey(key);
        List<MemoryFact> current = loadOrMigrateOrSeed();
        List<MemoryFact> matching = current.stream()
                .filter(MemoryFact::active)
                .filter(fact -> fact.canonicalKey().equals(canonical))
                .toList();
        if (matching.isEmpty()) {
            return new DeleteResult("NOT_FOUND", List.of(), List.of(),
                    "Активный факт «" + canonical + "» не найден.");
        }
        Instant now = Instant.now();
        String normalizedSource = normalizeSource(source);
        String normalizedReason = normalizeReason(reason == null ? "удаление факта" : reason);
        List<MemoryFact> next = new ArrayList<>();
        List<MemoryJournalEntry> entries = new ArrayList<>();
        for (MemoryFact fact : current) {
            if (matching.contains(fact)) {
                next.add(fact.withActive(false));
                entries.add(journal("DELETE", fact.id(), fact.canonicalKey(), fact.policy(), fact.scope(),
                        fact.value(), null, now, normalizedReason, normalizedSource, null));
            } else {
                next.add(fact);
            }
        }
        save(next);
        appendJournal(entries);
        return new DeleteResult("DELETED", List.copyOf(matching), List.copyOf(entries),
                "Удалено активных записей: " + matching.size() + ".");
    }

    /**
     * Очистка при завершении задачи: удаляет DELETE_ON_DONE-факты и рабочую память
     * сессии, сохраняя REPLACE/APPEND. Каждое удаление и итоговая очистка журналируются.
     */
    public synchronized CleanupResult cleanupOnDone(Map<String, String> working, String sessionId, String reason) {
        Map<String, String> workingCopy = working == null ? Map.of() : new LinkedHashMap<>(working);
        List<MemoryFact> current = loadOrMigrateOrSeed();
        Instant now = Instant.now();
        String normalizedReason = normalizeReason(reason == null ? "переход задачи в done" : reason);
        List<MemoryFact> deleted = new ArrayList<>();
        List<MemoryFact> next = new ArrayList<>();
        List<MemoryJournalEntry> entries = new ArrayList<>();

        for (MemoryFact fact : current) {
            if (fact.active() && fact.policy() == MemoryPolicy.DELETE_ON_DONE) {
                next.add(fact.withActive(false));
                deleted.add(fact);
                entries.add(journal("DELETE", fact.id(), fact.canonicalKey(), fact.policy(),
                        fact.scope(), fact.value(), null, now, normalizedReason, "SYSTEM", sessionId));
            } else {
                next.add(fact);
            }
        }

        for (Map.Entry<String, String> entry : workingCopy.entrySet()) {
            String canonical = registry.canonicalKey(entry.getKey());
            entries.add(journal("DELETE", null, canonical, MemoryPolicy.DELETE_ON_DONE,
                    MemoryScope.WORKING, entry.getValue(), null, now,
                    normalizedReason, "SYSTEM", sessionId));
        }

        String workingSummary = workingCopy.isEmpty() ? null : workingCopy.entrySet().stream()
                .map(entry -> entry.getKey() + "=" + entry.getValue())
                .collect(java.util.stream.Collectors.joining("; "));
        entries.add(journal("CLEANUP", null, "session.working", MemoryPolicy.DELETE_ON_DONE,
                MemoryScope.WORKING, workingSummary, null, now, normalizedReason, "SYSTEM", sessionId));

        if (!deleted.isEmpty()) {
            save(next);
        }
        appendJournal(entries);
        return new CleanupResult("CLEANED", List.copyOf(deleted), List.copyOf(workingCopy.keySet()),
                List.copyOf(entries), normalizedReason);
    }

    public synchronized List<MemoryJournalEntry> journal(int limit) {
        int effective = clampLimit(limit);
        if (!Files.exists(journalFile)) {
            return List.of();
        }
        try {
            List<String> lines = Files.readAllLines(journalFile, StandardCharsets.UTF_8);
            List<MemoryJournalEntry> result = new ArrayList<>();
            for (int i = lines.size() - 1; i >= 0 && result.size() < effective; i--) {
                String line = lines.get(i).strip();
                if (line.isEmpty()) {
                    continue;
                }
                try {
                    result.add(jsonMapper.readValue(line, MemoryJournalEntry.class));
                } catch (RuntimeException ignored) {
                    // повреждённая строка аудита не должна ломать API
                }
            }
            return List.copyOf(result);
        } catch (IOException error) {
            throw new IllegalStateException("Не удалось прочитать журнал памяти", error);
        }
    }

    public synchronized int clearJournal() {
        int count = journalSize();
        try {
            if (Files.exists(journalFile)) {
                Files.writeString(journalFile, "", StandardCharsets.UTF_8);
            }
        } catch (IOException error) {
            throw new IllegalStateException("Не удалось очистить журнал памяти", error);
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
        info.put("formatVersion", FORMAT_VERSION);
        info.put("directory", directory.toAbsolutePath().toString());
        info.put("factsFile", factsFile.toAbsolutePath().toString());
        info.put("journalFile", journalFile.toAbsolutePath().toString());
        info.put("legacyFile", legacyFile.toAbsolutePath().toString());
        info.put("legacyFileExists", Files.exists(legacyFile));
        info.put("factsFileExists", Files.exists(factsFile));
        info.put("journalEntries", journalSize());
        return info;
    }

    /** Только для тестов и диагностики: путь к версионированным фактам. */
    public Path factsFile() {
        return factsFile;
    }

    /** Только для тестов и диагностики: путь к append-only журналу памяти. */
    public Path journalFile() {
        return journalFile;
    }

    /** Только для тестов и диагностики: путь к старому формату Дня 14. */
    public Path legacyFile() {
        return legacyFile;
    }

    private Applied apply(List<MemoryFact> current, UpsertCommand command) {
        if (command == null) {
            throw MemoryException.badRequest("empty-command", "Тело команды памяти пустое.");
        }
        String rawKey = command.canonicalKey() == null || command.canonicalKey().isBlank()
                ? command.key() : command.canonicalKey();
        if (rawKey == null || rawKey.isBlank()) {
            throw MemoryException.badRequest("missing-key", "Не указан ключ факта памяти.");
        }
        if (command.value() == null || command.value().isBlank()) {
            throw MemoryException.badRequest("empty-value",
                    "Значение факта памяти не может быть пустым. Для удаления используйте DELETE /api/agent/memory/fact.");
        }
        String value = command.value().strip();
        if (value.length() > MAX_VALUE_LENGTH) {
            throw MemoryException.badRequest("value-too-long",
                    "Значение факта памяти длиннее " + MAX_VALUE_LENGTH + " символов.");
        }
        MemoryScope scope = command.scope() == null ? MemoryScope.LONG_TERM : command.scope();
        if (scope != MemoryScope.LONG_TERM) {
            throw MemoryException.badRequest("unsupported-scope",
                    "Версионированное хранилище принимает scope=LONG_TERM; рабочая память хранится в сессии.");
        }
        MemoryRule rule = registry.resolve(rawKey);
        MemoryRule canonicalRule = registry.byCanonicalKey(rule.canonicalKey());
        MemoryPolicy policy = canonicalRule != null ? canonicalRule.policy()
                : command.policy() != null ? command.policy() : rule.policy();
        String canonicalKey = rule.canonicalKey();
        String source = normalizeSource(command.source() == null ? "API" : command.source());
        String reason = normalizeReason(command.reason() == null ? "изменение памяти" : command.reason());
        Instant timestamp = command.timestamp() == null ? Instant.now() : command.timestamp();

        List<MemoryFact> next = new ArrayList<>(current);
        List<MemoryFact> sameKeyActive = current.stream()
                .filter(MemoryFact::active)
                .filter(fact -> fact.canonicalKey().equals(canonicalKey))
                .filter(fact -> fact.scope() == scope)
                .toList();

        if (policy == MemoryPolicy.APPEND) {
            for (MemoryFact fact : sameKeyActive) {
                if (fact.sameValue(value)) {
                    return new Applied(next, "DUPLICATE", fact, null, null,
                            "Такое значение уже есть в APPEND-истории «" + canonicalKey + "»; дубль не добавлен.",
                            false);
                }
            }
            MemoryFact fact = new MemoryFact(UUID.randomUUID().toString(), canonicalKey, value, policy,
                    scope, source, true, timestamp, timestamp);
            next.add(fact);
            MemoryJournalEntry entry = journal("APPEND", fact.id(), canonicalKey, policy, scope,
                    joinValues(sameKeyActive), value, timestamp, reason, source, null);
            return new Applied(next, "APPLIED", fact, null, entry,
                    "APPEND: значение добавлено в «" + canonicalKey + "» без дублей.", true);
        }

        MemoryFact previous = sameKeyActive.stream()
                .max(Comparator.comparing(MemoryFact::updatedAt).thenComparing(MemoryFact::id))
                .orElse(null);
        if (previous != null) {
            if (!timestamp.isAfter(previous.updatedAt())) {
                return new Applied(next, "STALE", previous, previous, null,
                        "Устаревшая запись «" + canonicalKey + "» (timestamp " + timestamp
                                + ") не может перезаписать более новую (" + previous.updatedAt()
                                + "); значение не изменено.",
                        false);
            }
            if (previous.sameValue(value)) {
                // Значение не изменилось, но timestamp подтверждения более поздний:
                // фиксируем его, чтобы ещё более старая запись не смогла перезаписать факт.
                MemoryFact refreshed = new MemoryFact(previous.id(), previous.canonicalKey(),
                        previous.value(), previous.policy(), previous.scope(), previous.source(),
                        true, previous.createdAt(), timestamp);
                next.replaceAll(candidate -> candidate.id().equals(previous.id()) ? refreshed : candidate);
                return new Applied(next, "UNCHANGED", refreshed, previous, null,
                        "Значение «" + canonicalKey + "» уже актуально; timestamp подтверждения обновлён.",
                        true);
            }
        }

        for (MemoryFact fact : sameKeyActive) {
            next.replaceAll(candidate -> candidate.id().equals(fact.id()) ? candidate.withActive(false) : candidate);
        }
        MemoryFact fact = new MemoryFact(UUID.randomUUID().toString(), canonicalKey, value, policy,
                scope, source, true, timestamp, timestamp);
        next.add(fact);
        MemoryJournalEntry entry = journal("REPLACE", fact.id(), canonicalKey, policy, scope,
                previous == null ? null : previous.value(), value, timestamp, reason, source, null);
        String message = previous == null
                ? "Создан факт «" + canonicalKey + "» (" + policy.code() + ")."
                : "REPLACE: «" + canonicalKey + "» заменён " + previous.value() + " → " + value
                        + "; старое значение деактивировано.";
        return new Applied(next, "APPLIED", fact, previous, entry, message, true);
    }

    private List<MemoryFact> loadOrMigrateOrSeed() {
        if (Files.exists(factsFile)) {
            try {
                var type = jsonMapper.getTypeFactory()
                        .constructCollectionType(ArrayList.class, MemoryFact.class);
                List<MemoryFact> loaded = jsonMapper.readValue(Files.readString(factsFile), type);
                return new ArrayList<>(loaded == null ? List.of() : loaded);
            } catch (IOException error) {
                throw new IllegalStateException("Не удалось прочитать долговременную память", error);
            }
        }
        if (Files.exists(legacyFile)) {
            return migrateLegacy();
        }
        List<MemoryFact> seed = seedFacts();
        save(seed);
        return new ArrayList<>(seed);
    }

    private List<MemoryFact> migrateLegacy() {
        Map<String, String> legacy;
        try {
            var type = jsonMapper.getTypeFactory().constructMapType(LinkedHashMap.class, String.class, String.class);
            legacy = jsonMapper.readValue(Files.readString(legacyFile), type);
        } catch (Exception error) {
            legacy = new LinkedHashMap<>();
        }
        Instant base = Instant.now();
        try {
            base = Files.getLastModifiedTime(legacyFile).toInstant();
        } catch (IOException ignored) {
            // используем текущее время
        }
        List<MemoryFact> current = new ArrayList<>();
        List<MemoryJournalEntry> entries = new ArrayList<>();
        long offset = 0;
        for (Map.Entry<String, String> entry : legacy.entrySet()) {
            if (entry.getKey() == null || entry.getValue() == null || entry.getValue().isBlank()) {
                continue;
            }
            Instant timestamp = base.plusNanos(offset++);
            Applied applied = apply(current, new UpsertCommand(entry.getKey(), null, entry.getValue(),
                    null, MemoryScope.LONG_TERM, "MIGRATION",
                    "миграция старого формата long-term.json", timestamp));
            current = new ArrayList<>(applied.facts());
            if (applied.journal() != null) {
                MemoryJournalEntry sourceEntry = applied.journal();
                entries.add(journal("MIGRATE", sourceEntry.factId(), sourceEntry.canonicalKey(),
                        sourceEntry.policy(), sourceEntry.scope(), null, sourceEntry.newValue(),
                        sourceEntry.timestamp(), "миграция старого формата long-term.json",
                        "MIGRATION", null));
            }
        }
        save(current);
        appendJournal(entries);
        return current;
    }

    private List<MemoryFact> seedFacts() {
        Instant now = Instant.now();
        List<MemoryFact> seed = new ArrayList<>();
        seed.add(seedFact("project.name", "Колобок", now));
        seed.add(seedFact("project.deadline", "15 декабря", now));
        seed.add(seedFact("project.budget", "300 000 ₽", now));
        seed.add(seedFact("project.restriction", "нельзя использовать внешние API", now));
        seed.add(seedFact("project.stack", "Java", now));
        return seed;
    }

    private MemoryFact seedFact(String key, String value, Instant now) {
        MemoryRule rule = registry.byCanonicalKey(key);
        MemoryPolicy policy = rule == null ? MemoryPolicy.REPLACE : rule.policy();
        return new MemoryFact(UUID.randomUUID().toString(), key, value, policy,
                MemoryScope.LONG_TERM, "SEED", true, now, now);
    }

    private Map<String, List<MemoryFact>> groupByCanonicalKey(List<MemoryFact> facts) {
        Map<String, List<MemoryFact>> grouped = new java.util.TreeMap<>();
        for (MemoryFact fact : facts) {
            grouped.computeIfAbsent(fact.canonicalKey(), key -> new ArrayList<>()).add(fact);
        }
        Map<String, List<MemoryFact>> ordered = new LinkedHashMap<>();
        grouped.forEach((key, value) -> ordered.put(key, List.copyOf(value)));
        return ordered;
    }

    private String joinValues(List<MemoryFact> facts) {
        if (facts == null || facts.isEmpty()) {
            return null;
        }
        return facts.stream().map(MemoryFact::value)
                .collect(java.util.stream.Collectors.joining(" | "));
    }

    private MemoryJournalEntry journal(String operation, String factId, String canonicalKey,
                                      MemoryPolicy policy, MemoryScope scope, String oldValue,
                                      String newValue, Instant timestamp, String reason, String source,
                                      String sessionId) {
        return new MemoryJournalEntry(UUID.randomUUID().toString(), timestamp, operation, factId,
                canonicalKey, policy, scope, oldValue, newValue, reason, source, sessionId);
    }

    private void save(List<MemoryFact> facts) {
        try {
            Files.createDirectories(directory);
            Path temp = directory.resolve("long-term-facts.json.tmp");
            Files.writeString(temp, jsonMapper.writeValueAsString(facts), StandardCharsets.UTF_8);
            try {
                Files.move(temp, factsFile, StandardCopyOption.REPLACE_EXISTING,
                        StandardCopyOption.ATOMIC_MOVE);
            } catch (IOException atomicFailure) {
                Files.move(temp, factsFile, StandardCopyOption.REPLACE_EXISTING);
            }
        } catch (IOException error) {
            throw new IllegalStateException("Не удалось сохранить долговременную память", error);
        }
    }

    private void appendJournal(List<MemoryJournalEntry> entries) {
        if (entries == null || entries.isEmpty()) {
            return;
        }
        try {
            Files.createDirectories(directory);
            StringBuilder text = new StringBuilder();
            for (MemoryJournalEntry entry : entries) {
                text.append(jsonMapper.writeValueAsString(entry)).append(System.lineSeparator());
            }
            Files.writeString(journalFile, text.toString(), StandardCharsets.UTF_8,
                    StandardOpenOption.CREATE, StandardOpenOption.APPEND);
        } catch (IOException error) {
            throw new IllegalStateException("Не удалось записать журнал памяти", error);
        }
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
        return normalized.length() > MAX_SOURCE_LENGTH
                ? normalized.substring(0, MAX_SOURCE_LENGTH) : normalized;
    }

    private String normalizeReason(String reason) {
        if (reason == null || reason.isBlank()) {
            return "изменение памяти";
        }
        String normalized = reason.strip();
        return normalized.length() > MAX_REASON_LENGTH
                ? normalized.substring(0, MAX_REASON_LENGTH) : normalized;
    }
}
