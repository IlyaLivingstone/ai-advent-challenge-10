package com.ilyalivingstone.aiadvent.day19;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import tools.jackson.databind.json.JsonMapper;

class MemoryStoreTest {

    private static final Instant T1 = Instant.parse("2030-01-01T10:00:00Z");
    private static final Instant T2 = Instant.parse("2030-01-02T10:00:00Z");
    private static final Instant T3 = Instant.parse("2030-01-03T10:00:00Z");

    @TempDir
    Path directory;

    private MemoryStore store;

    @BeforeEach
    void setUp() {
        store = new MemoryStore(JsonMapper.builder().build(), new MemoryRuleRegistry(), directory.toString());
    }

    @Test
    void seedsVersionedFactsWithPolicyScopeAndTimestamps() {
        List<MemoryFact> facts = store.facts();

        assertThat(facts).isNotEmpty();
        assertThat(facts).allSatisfy(fact -> {
            assertThat(fact.id()).isNotBlank();
            assertThat(fact.canonicalKey()).isNotBlank();
            assertThat(fact.policy()).isNotNull();
            assertThat(fact.scope()).isEqualTo(MemoryScope.LONG_TERM);
            assertThat(fact.createdAt()).isNotNull();
            assertThat(fact.updatedAt()).isNotNull();
        });
        assertThat(facts).filteredOn(fact -> fact.canonicalKey().equals("project.deadline"))
                .singleElement()
                .satisfies(fact -> {
                    assertThat(fact.value()).isEqualTo("15 декабря");
                    assertThat(fact.policy()).isEqualTo(MemoryPolicy.REPLACE);
                });
        assertThat(Files.exists(store.factsFile())).isTrue();
        assertThat(store.factsFile().getParent()).isEqualTo(directory);
        assertThat(store.journalFile().getParent()).isEqualTo(directory);
    }

    @Test
    void replaceKeepsSingleActiveValueAndJournalsOldToNew() {
        MemoryStore.UpsertResult first = store.upsert(replace("срок", "10 декабря", T1));
        assertThat(first.status()).isEqualTo("APPLIED");
        assertThat(first.fact().canonicalKey()).isEqualTo("project.deadline");
        assertThat(first.fact().policy()).isEqualTo(MemoryPolicy.REPLACE);
        assertThat(first.journal().operation()).isEqualTo("REPLACE");
        assertThat(first.journal().oldValue()).isEqualTo("15 декабря");
        assertThat(first.journal().newValue()).isEqualTo("10 декабря");

        MemoryStore.UpsertResult second = store.upsert(replace("дедлайн", "20 декабря", T2));
        assertThat(second.status()).isEqualTo("APPLIED");
        assertThat(second.previous().value()).isEqualTo("10 декабря");
        assertThat(second.journal().operation()).isEqualTo("REPLACE");
        assertThat(second.journal().oldValue()).isEqualTo("10 декабря");
        assertThat(second.journal().newValue()).isEqualTo("20 декабря");
        assertThat(second.journal().timestamp()).isEqualTo(T2);

        List<MemoryFact> deadlineFacts = store.facts().stream()
                .filter(fact -> fact.canonicalKey().equals("project.deadline")).toList();
        assertThat(deadlineFacts).filteredOn(MemoryFact::active).singleElement()
                .satisfies(fact -> {
                    assertThat(fact.value()).isEqualTo("20 декабря");
                    assertThat(fact.updatedAt()).isEqualTo(T2);
                });
        assertThat(deadlineFacts).filteredOn(fact -> !fact.active())
                .extracting(MemoryFact::value)
                .containsExactlyInAnyOrder("15 декабря", "10 декабря");

        assertThat(store.longTerm()).containsEntry("project.deadline", "20 декабря");
        assertThat(store.promptBlock()).contains("20 декабря")
                .doesNotContain("15 декабря")
                .contains("Приоритет изменяемых фактов")
                .contains("timestamp")
                .contains("ограничения");
        assertThat(store.journal(10)).hasSize(2);
    }

    @Test
    void staleOutOfOrderWriteCannotOverwriteNewerValue() {
        store.upsert(replace("срок", "20 декабря", T2));
        int journalBefore = store.journalSize();

        MemoryStore.UpsertResult stale = store.upsert(replace("срок", "1 декабря", T1));

        assertThat(stale.status()).isEqualTo("STALE");
        assertThat(stale.journal()).isNull();
        assertThat(stale.fact().value()).isEqualTo("20 декабря");
        assertThat(store.journalSize()).isEqualTo(journalBefore);
        assertThat(store.longTerm()).containsEntry("project.deadline", "20 декабря");
        assertThat(store.promptBlock()).contains("20 декабря").doesNotContain("1 декабря");
    }

    @Test
    void sameValueWithLaterTimestampConfirmsFactAndBlocksOlderWrite() {
        store.upsert(replace("срок", "20 декабря", T1));
        MemoryStore.UpsertResult confirmed = store.upsert(replace("срок", "20 декабря", T2));
        assertThat(confirmed.status()).isEqualTo("UNCHANGED");
        assertThat(confirmed.fact().updatedAt()).isEqualTo(T2);

        MemoryStore.UpsertResult stale = store.upsert(replace("срок", "1 декабря", T1.plusSeconds(1)));
        assertThat(stale.status()).isEqualTo("STALE");
        assertThat(store.longTerm()).containsEntry("project.deadline", "20 декабря");
    }

    @Test
    void appendAccumulatesWithoutDuplicates() {
        MemoryStore.UpsertResult first = store.upsert(append("решение", "Выбрали Spring Boot", T1));
        assertThat(first.status()).isEqualTo("APPLIED");
        assertThat(first.fact().policy()).isEqualTo(MemoryPolicy.APPEND);

        MemoryStore.UpsertResult duplicate = store.upsert(append("решение", "  выбрали   spring boot ", T2));
        assertThat(duplicate.status()).isEqualTo("DUPLICATE");
        assertThat(duplicate.journal()).isNull();

        MemoryStore.UpsertResult second = store.upsert(append("история", "Срок сдвинут", T3));
        assertThat(second.status()).isEqualTo("APPLIED");

        assertThat(store.facts()).filteredOn(fact -> fact.active()
                        && fact.canonicalKey().equals("project.decisions"))
                .singleElement()
                .satisfies(fact -> assertThat(fact.value()).isEqualTo("Выбрали Spring Boot"));
        assertThat(store.longTerm().get("project.decisions")).contains("Выбрали Spring Boot");
        assertThat(store.longTerm().get("project.history")).contains("Срок сдвинут");
        assertThat(store.promptBlock()).contains("APPEND").contains("Выбрали Spring Boot");
        assertThat(store.journal(10)).hasSize(2);
    }

    @Test
    void deleteOnDoneCleanupRemovesTemporaryAndWorkingButKeepsLongTerm() {
        store.upsert(new MemoryStore.UpsertCommand("task.blocker", null, "ждём доступ к API",
                null, null, "TEST", "временный фактор", T1));
        store.upsert(new MemoryStore.UpsertCommand("status", null, "в работе",
                null, null, "TEST", "статус проекта", T1));

        MemoryStore.CleanupResult cleanup = store.cleanupOnDone(
                Map.of("task.goal", "Проверить память", "task.nextStep", "Сделать done"),
                "session-1", "тест done"
        );

        assertThat(cleanup.status()).isEqualTo("CLEANED");
        assertThat(cleanup.deletedFacts()).extracting(MemoryFact::canonicalKey)
                .contains("task.blocker");
        assertThat(cleanup.clearedWorkingKeys()).contains("task.goal", "task.nextStep");
        assertThat(cleanup.journal()).anyMatch(entry -> entry.operation().equals("DELETE")
                && "WORKING".equals(entry.scope().code()));
        assertThat(cleanup.journal()).anyMatch(entry -> entry.operation().equals("CLEANUP")
                && "session-1".equals(entry.sessionId()));

        assertThat(store.activeFacts()).noneMatch(fact -> fact.canonicalKey().equals("task.blocker"));
        assertThat(store.activeFacts()).anyMatch(fact -> fact.canonicalKey().equals("project.status")
                && fact.value().equals("в работе"));
        assertThat(store.promptBlock()).doesNotContain("ждём доступ к API")
                .contains("в работе");

        MemoryStore reopened = new MemoryStore(JsonMapper.builder().build(),
                new MemoryRuleRegistry(), directory.toString());
        assertThat(reopened.activeFacts()).noneMatch(fact -> fact.canonicalKey().equals("task.blocker"));
        assertThat(reopened.longTerm()).containsEntry("project.status", "в работе");
    }

    @Test
    void explicitDeleteJournalsOldValueAndDeactivatesFact() {
        store.upsert(replace("статус", "в работе", T1));

        MemoryStore.DeleteResult result = store.delete("project.status", "TEST", "ручное удаление");

        assertThat(result.status()).isEqualTo("DELETED");
        assertThat(result.journal()).singleElement().satisfies(entry -> {
            assertThat(entry.operation()).isEqualTo("DELETE");
            assertThat(entry.oldValue()).isEqualTo("в работе");
            assertThat(entry.newValue()).isNull();
        });
        assertThat(store.activeFacts()).noneMatch(fact -> fact.canonicalKey().equals("project.status"));
        assertThat(store.promptBlock()).doesNotContain("в работе");
    }

    @Test
    void legacyFlatFileIsMigratedWithTimestampsAndPersisted() throws Exception {
        Files.createDirectories(directory);
        Files.writeString(directory.resolve("long-term.json"),
                "{\"project.deadline\":\"20 декабря\",\"решение\":\"Выбрали Java\","
                        + "\"project.status\":\"в работе\"}");
        MemoryStore migrated = new MemoryStore(JsonMapper.builder().build(),
                new MemoryRuleRegistry(), directory.toString());

        List<MemoryFact> facts = migrated.facts();
        assertThat(facts).allSatisfy(fact -> {
            assertThat(fact.createdAt()).isNotNull();
            assertThat(fact.updatedAt()).isNotNull();
            assertThat(fact.source()).isEqualTo("MIGRATION");
        });
        assertThat(migrated.longTerm()).containsEntry("project.deadline", "20 декабря")
                .containsEntry("project.status", "в работе");
        assertThat(migrated.longTerm().get("project.decisions")).contains("Выбрали Java");
        assertThat(Files.exists(migrated.factsFile())).isTrue();
        assertThat(Files.exists(migrated.legacyFile())).isTrue();
        assertThat(migrated.journalSize()).isGreaterThanOrEqualTo(3);
        assertThat(migrated.journal(10)).allMatch(entry -> entry.operation().equals("MIGRATE"));

        MemoryStore reopened = new MemoryStore(JsonMapper.builder().build(),
                new MemoryRuleRegistry(), directory.toString());
        assertThat(reopened.longTerm()).isEqualTo(migrated.longTerm());
        assertThat(reopened.facts()).hasSameSizeAs(migrated.facts());
    }

    @Test
    void factsAndJournalSurviveReopen() {
        store.upsert(replace("срок", "20 декабря", T1));
        store.upsert(append("решение", "Выбрали Java", T2));
        Map<String, String> before = store.longTerm();
        int journalBefore = store.journalSize();

        MemoryStore reopened = new MemoryStore(JsonMapper.builder().build(),
                new MemoryRuleRegistry(), directory.toString());

        assertThat(reopened.longTerm()).isEqualTo(before);
        assertThat(reopened.journalSize()).isEqualTo(journalBefore);
        assertThat(reopened.promptBlock()).doesNotContain("15 декабря");
    }

    @Test
    void clearDeactivatesEverythingAndJournalIsAppendOnly() {
        store.upsert(replace("статус", "в работе", T1));
        int journalBefore = store.journalSize();

        MemoryStore.CleanupResult result = store.clear("TEST", "полная очистка");

        assertThat(result.status()).isEqualTo("CLEARED");
        assertThat(store.activeFacts()).isEmpty();
        assertThat(store.longTerm()).isEmpty();
        assertThat(store.journalSize()).isGreaterThan(journalBefore);
        assertThat(store.journal(10)).anyMatch(entry -> entry.operation().equals("CLEANUP"));
    }

    @Test
    void naturalAndCanonicalLlmKeysCollapseIntoOneActiveFact() {
        Map<String, String> extracted = new LinkedHashMap<>();
        extracted.put("требование проекта", "вместо YAML использовать CSV");
        extracted.put("project.requirements", "выгрузка в CSV");
        extracted.put("архитектурный подход", "модульный монолит");
        extracted.put("architecture", "монолит с ядром");
        extracted.put("project.approach", "модульное ядро");
        extracted.put("project.decision", "выбрали Java");
        extracted.put("project.change", "срок сдвинут");

        List<MemoryStore.UpsertResult> results = store.applyExtracted(
                extracted, "TEST", "реальные ключи LLM", T1);

        assertThat(results).allMatch(result -> result.status().equals("APPLIED"));
        assertThat(store.activeFacts())
                .filteredOn(fact -> fact.canonicalKey().equals("project.requirements"))
                .singleElement()
                .satisfies(fact -> assertThat(fact.value()).isEqualTo("выгрузка в CSV"));
        assertThat(store.activeFacts())
                .filteredOn(fact -> fact.canonicalKey().equals("project.approach"))
                .singleElement()
                .satisfies(fact -> assertThat(fact.value()).isEqualTo("модульное ядро"));
        assertThat(store.activeFacts())
                .filteredOn(fact -> fact.canonicalKey().equals("project.decisions"))
                .singleElement()
                .satisfies(fact -> {
                    assertThat(fact.value()).isEqualTo("выбрали Java");
                    assertThat(fact.policy()).isEqualTo(MemoryPolicy.APPEND);
                });
        assertThat(store.activeFacts())
                .filteredOn(fact -> fact.canonicalKey().equals("project.history"))
                .singleElement()
                .satisfies(fact -> {
                    assertThat(fact.value()).isEqualTo("срок сдвинут");
                    assertThat(fact.policy()).isEqualTo(MemoryPolicy.APPEND);
                });
        assertThat(store.longTerm()).doesNotContainKeys(
                "требование.проекта", "архитектурный.подход", "project.decision", "project.change");
        assertThat(store.promptBlock())
                .contains("выгрузка в CSV")
                .contains("модульное ядро")
                .contains("project.history")
                .doesNotContain("вместо YAML использовать CSV")
                .doesNotContain("модульный монолит")
                .doesNotContain("монолит с ядром");
    }

    @Test
    void validationRejectsBadInputBeforeChangingStorage() {
        int journalBefore = store.journalSize();
        assertThatThrownBy(() -> store.upsert(new MemoryStore.UpsertCommand(
                "срок", null, "   ", null, null, "TEST", null, T1)))
                .isInstanceOf(MemoryException.class)
                .hasMessageContaining("не может быть пустым");
        assertThatThrownBy(() -> store.upsert(new MemoryStore.UpsertCommand(
                null, null, "x", null, null, "TEST", null, T1)))
                .isInstanceOf(MemoryException.class)
                .hasMessageContaining("Не указан ключ");
        assertThat(store.journalSize()).isEqualTo(journalBefore);
    }

    private MemoryStore.UpsertCommand replace(String key, String value, Instant timestamp) {
        return new MemoryStore.UpsertCommand(key, null, value, MemoryPolicy.REPLACE,
                MemoryScope.LONG_TERM, "TEST", "тест REPLACE", timestamp);
    }

    private MemoryStore.UpsertCommand append(String key, String value, Instant timestamp) {
        return new MemoryStore.UpsertCommand(key, null, value, MemoryPolicy.APPEND,
                MemoryScope.LONG_TERM, "TEST", "тест APPEND", timestamp);
    }
}
