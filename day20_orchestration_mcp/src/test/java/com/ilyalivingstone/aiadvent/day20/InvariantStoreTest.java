package com.ilyalivingstone.aiadvent.day20;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import tools.jackson.databind.json.JsonMapper;

class InvariantStoreTest {

    @TempDir
    Path directory;

    private InvariantStore store;

    @BeforeEach
    void setUp() {
        store = new InvariantStore(JsonMapper.builder().build(), directory.toString());
    }

    @Test
    void seedsAreStoredSeparatelyFromSessionsAndJournalStartsEmpty() {
        List<Invariant> invariants = store.list();

        assertThat(invariants).hasSize(5);
        assertThat(invariants.stream().filter(Invariant::active)).hasSize(4);
        assertThat(invariants)
                .extracting(Invariant::type)
                .contains(InvariantType.ARCHITECTURE, InvariantType.TECH_STACK,
                        InvariantType.EXTERNAL_API, InvariantType.BUSINESS_RULE);
        assertThat(Files.exists(store.invariantsFile())).isTrue();
        assertThat(store.invariantsFile().getParent().getFileName().toString()).isEqualTo(directory.getFileName().toString());
        assertThat(store.invariantsFile().toString()).doesNotContain("sessions");
        assertThat(store.journalSize()).isZero();

        InvariantStore reopened = new InvariantStore(JsonMapper.builder().build(), directory.toString());
        assertThat(reopened.list()).isEqualTo(invariants);
    }

    @Test
    void changeWritesDiffAndIncrementsVersion() {
        Invariant before = store.byId("inv-stack-java");

        InvariantStore.ChangeResult result = store.change(new InvariantStore.ChangeCommand(
                before.id(), before.version(), "Java 21 + Spring Boot; только JVM",
                null, "API:test", "явная команда"
        ));

        assertThat(result.invariant().version()).isEqualTo(before.version() + 1);
        assertThat(result.invariant().value()).isEqualTo("Java 21 + Spring Boot; только JVM");
        assertThat(result.invariant().source()).isEqualTo("API:test");
        assertThat(result.change().action()).isEqualTo("UPDATE");
        assertThat(result.change().oldValue()).isEqualTo(before.value());
        assertThat(result.change().newValue()).isEqualTo("Java 21 + Spring Boot; только JVM");
        assertThat(result.change().oldVersion()).isEqualTo(before.version());
        assertThat(result.change().newVersion()).isEqualTo(before.version() + 1);
        assertThat(result.change().source()).isEqualTo("API:test");

        assertThat(store.journalSize()).isEqualTo(1);
        assertThat(store.journal(10)).singleElement()
                .satisfies(change -> {
                    assertThat(change.invariantId()).isEqualTo(before.id());
                    assertThat(change.oldValue()).isEqualTo(before.value());
                    assertThat(change.newValue()).isEqualTo(result.invariant().value());
                });

        InvariantStore reopened = new InvariantStore(JsonMapper.builder().build(), directory.toString());
        assertThat(reopened.byId(before.id()).value()).isEqualTo("Java 21 + Spring Boot; только JVM");
        assertThat(reopened.byId(before.id()).version()).isEqualTo(before.version() + 1);
    }

    @Test
    void activationIsExplicitAndJournaled() {
        Invariant before = store.byId("inv-deployment-on-prem");
        assertThat(before.active()).isFalse();

        InvariantStore.ChangeResult result = store.change(new InvariantStore.ChangeCommand(
                before.id(), before.version(), null, true, "UI", "включить правило"
        ));

        assertThat(result.invariant().active()).isTrue();
        assertThat(result.change().action()).isEqualTo("ACTIVATE");
        assertThat(result.change().oldActive()).isFalse();
        assertThat(result.change().newActive()).isTrue();
        assertThat(result.change().oldValue()).isEqualTo(before.value());
        assertThat(result.change().newValue()).isEqualTo(before.value());
        assertThat(store.active()).hasSize(5);
    }

    @Test
    void staleVersionIsAConflictAndChangesNothing() {
        Invariant before = store.byId("inv-external-api-ban");

        assertThatThrownBy(() -> store.change(new InvariantStore.ChangeCommand(
                before.id(), before.version() + 5, "новое значение", null, "API", null
        )))
                .isInstanceOf(InvariantException.class)
                .hasMessageContaining("Конфликт версий")
                .satisfies(error -> {
                    InvariantException conflict = (InvariantException) error;
                    assertThat(conflict.code()).isEqualTo("version-conflict");
                    assertThat(conflict.statusCode()).isEqualTo(409);
                    assertThat(conflict.expectedVersion()).isEqualTo(before.version() + 5);
                    assertThat(conflict.actualVersion()).isEqualTo(before.version());
                });

        assertThat(store.byId(before.id()).value()).isEqualTo(before.value());
        assertThat(store.byId(before.id()).version()).isEqualTo(before.version());
        assertThat(store.journalSize()).isZero();
    }

    @Test
    void noOpCommandDoesNotWriteJournal() {
        Invariant before = store.byId("inv-business-rules");

        assertThatThrownBy(() -> store.change(new InvariantStore.ChangeCommand(
                before.id(), before.version(), before.value(), before.active(), "API", null
        )))
                .isInstanceOf(InvariantException.class)
                .hasMessageContaining("Изменений нет");
        assertThat(store.journalSize()).isZero();
    }

    @Test
    void resetRestoresSeedValuesAndWritesOldToNew() {
        Invariant external = store.byId("inv-external-api-ban");
        store.change(new InvariantStore.ChangeCommand(
                external.id(), external.version(), "Внешние API разрешены", null, "API", null
        ));

        InvariantStore.ResetResult result = store.reset("API:reset");

        Invariant restored = store.byId(external.id());
        assertThat(restored.value()).isEqualTo(external.value());
        assertThat(restored.active()).isTrue();
        assertThat(restored.version()).isGreaterThan(external.version());
        assertThat(result.changes()).hasSize(1);
        assertThat(result.changes().getFirst().action()).isEqualTo("RESET");
        assertThat(result.changes().getFirst().oldValue()).isEqualTo("Внешние API разрешены");
        assertThat(result.changes().getFirst().newValue()).isEqualTo(external.value());
        assertThat(store.journalSize()).isEqualTo(2);
    }

    @Test
    void validationRejectsBadCommandsBeforeWriting() {
        assertThatThrownBy(() -> store.change(new InvariantStore.ChangeCommand(
                "inv-stack-java", null, "   ", null, "API", null)))
                .isInstanceOf(InvariantException.class)
                .hasMessageContaining("не может быть пустым");
        assertThatThrownBy(() -> store.change(new InvariantStore.ChangeCommand(
                "unknown", null, "x", null, "API", null)))
                .isInstanceOf(InvariantException.class)
                .hasMessageContaining("не найден");
        assertThatThrownBy(() -> store.change(new InvariantStore.ChangeCommand(
                "inv-stack-java", null, null, null, "API", null)))
                .isInstanceOf(InvariantException.class)
                .hasMessageContaining("value и/или active");
        assertThat(store.journalSize()).isZero();
    }

    @Test
    void journalIsAppendOnlyAndNewestFirst() {
        Invariant stack = store.byId("inv-stack-java");
        InvariantStore.ChangeResult first = store.change(new InvariantStore.ChangeCommand(
                stack.id(), stack.version(), "Java 21", null, "API", "first"));
        InvariantStore.ChangeResult second = store.change(new InvariantStore.ChangeCommand(
                stack.id(), first.invariant().version(), "Java 21 + Spring Boot", true, "API", "second"));

        List<InvariantChange> journal = store.journal(10);
        assertThat(journal).hasSize(2);
        assertThat(journal.get(0).changeId()).isEqualTo(second.change().changeId());
        assertThat(journal.get(1).changeId()).isEqualTo(first.change().changeId());
        assertThat(store.journal(1)).hasSize(1);
    }
}
