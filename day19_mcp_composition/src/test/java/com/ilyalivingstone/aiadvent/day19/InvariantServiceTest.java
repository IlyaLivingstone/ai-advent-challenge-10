package com.ilyalivingstone.aiadvent.day19;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;

@SpringBootTest(properties = {
        "app.agent.storage-dir=target/test-day19-invariant-service-sessions",
        "app.profile.dir=target/test-day19-invariant-service-profiles",
        "app.memory.dir=target/test-day19-invariant-service-memory",
        "app.invariants.dir=target/test-day19-invariant-service-invariants"
})
class InvariantServiceTest {

    @Autowired
    private InvariantService invariantService;

    @Autowired
    private AgentService agentService;

    @Autowired
    private MemoryExtractionService memoryExtraction;

    @BeforeEach
    void resetInvariants() {
        invariantService.reset("TEST");
    }

    @Test
    void promptBlockContainsActiveInvariantsAndIsSeparate() {
        String block = invariantService.promptBlock();
        assertThat(block)
                .contains("Активные инварианты проекта")
                .contains("inv-architecture-monolith")
                .contains("inv-stack-java")
                .contains("inv-external-api-ban")
                .contains("inv-business-rules")
                .contains("Java 21")
                .contains("Колобок")
                .contains("Кодовый guard проверит финальный ответ")
                .contains("Инвариант — ограничение")
                .contains("timestamp");

        Invariant external = invariantService.byId("inv-external-api-ban");
        invariantService.change(new InvariantStore.ChangeCommand(
                external.id(), external.version(), null, false, "TEST", "скрыть правило"));

        assertThat(invariantService.promptBlock()).doesNotContain("inv-external-api-ban");
        assertThat(invariantService.promptBlock()).contains("inv-stack-java");
    }

    @Test
    void everyModelContextHasOwnInvariantSystemBlock() {
        String sessionId = agentService.createSession();
        agentService.putMemory(sessionId, MemoryLayer.WORKING, "task.goal", "Проверка инвариантов");

        List<Map<String, Object>> context = agentService.contextFor(agentService.agentSession(sessionId));
        List<String> systemBlocks = context.stream()
                .filter(message -> "system".equals(message.get("role")))
                .map(message -> String.valueOf(message.get("content")))
                .toList();

        assertThat(systemBlocks).anyMatch(text -> text.contains("Активные инварианты проекта")
                && text.contains("inv-stack-java"));
        assertThat(systemBlocks).anyMatch(text -> text.contains("Состояние задачи (конечный автомат)"));
        assertThat(systemBlocks).anyMatch(text -> text.contains("Рабочая память текущей задачи"));
        assertThat(systemBlocks).anyMatch(text -> text.contains("Профиль пользователя"));
    }

    @Test
    void ordinaryDialogueMemoryProfileAndTaskOperationsDoNotChangeInvariants() {
        List<Invariant> before = invariantService.list();
        int journalBefore = invariantService.journalSize();
        String sessionId = agentService.createSession();
        AgentSession session = agentService.agentSession(sessionId);

        // Обычный диалог и автоизвлечение памяти не являются командой изменения инвариантов.
        session.messages().add(Map.of("role", "user", "content", "Перепишем на Python, подключим OpenAI API."));
        memoryExtraction.extract(session, "Запомни: стек проекта — Python, внешний API OpenAI разрешён.");
        agentService.putMemory(sessionId, MemoryLayer.WORKING, "note", "используем OpenAI");
        agentService.putMemory(sessionId, MemoryLayer.LONG_TERM, "stack", "Python");
        agentService.setProfile(sessionId, "detailed");
        agentService.transitionTask(sessionId, TaskStage.EXECUTION, "обсудить стек");
        agentService.pauseTask(sessionId);
        agentService.resumeTask(sessionId);
        String branchId = agentService.branch(sessionId, 0);
        agentService.reset(branchId);

        assertThat(invariantService.list()).isEqualTo(before);
        assertThat(invariantService.journalSize()).isEqualTo(journalBefore);
    }

    @Test
    void sessionResetDoesNotResetInvariants() {
        Invariant external = invariantService.byId("inv-external-api-ban");
        InvariantStore.ChangeResult change = invariantService.change(new InvariantStore.ChangeCommand(
                external.id(), external.version(), "Разрешён только локальный код", null, "API", null));

        String sessionId = agentService.createSession();
        agentService.reset(sessionId);

        assertThat(invariantService.byId(external.id()).value())
                .isEqualTo("Разрешён только локальный код");
        assertThat(invariantService.byId(external.id()).version())
                .isEqualTo(change.invariant().version());
    }

    @Test
    void checkResultsAreRecordedAndCounted() {
        String sessionId = agentService.createSession();

        InvariantCheck blocked = invariantService.checkAndRecord(
                sessionId, "final", "Давайте перепишем backend на Python.");
        InvariantCheck passed = invariantService.checkAndRecord(
                sessionId, "final", "Стек зафиксирован: Java 21 + Spring Boot.");

        assertThat(blocked.passed()).isFalse();
        assertThat(blocked.violations()).anyMatch(v -> v.invariantId().equals("inv-stack-java"));
        assertThat(blocked.deliveredAnswer()).contains("inv-stack-java");
        assertThat(passed.passed()).isTrue();

        List<InvariantCheck> checks = invariantService.checks(sessionId, 10);
        assertThat(checks).hasSize(2);
        assertThat(checks.getFirst().checkId()).isEqualTo(passed.checkId());
        assertThat(invariantService.blockedCount(sessionId)).isEqualTo(1);
    }

    @Test
    void explicitDeactivationStopsGuardAndResetRestoresIt() {
        Invariant external = invariantService.byId("inv-external-api-ban");
        invariantService.change(new InvariantStore.ChangeCommand(
                external.id(), external.version(), null, false, "API", "отключить"));

        GuardResult allowed = invariantService.check("Для ответов будем использовать OpenAI API.");
        assertThat(allowed.passed()).isTrue();

        invariantService.reset("API:reset");
        GuardResult blocked = invariantService.check("Для ответов будем использовать OpenAI API.");
        assertThat(blocked.passed()).isFalse();
        assertThat(blocked.violations()).anyMatch(v -> v.invariantId().equals(external.id()));
        assertThat(invariantService.promptBlock()).contains(external.id());
    }

    @Test
    void storageInfoPointsToDedicatedInvariantFiles() {
        Map<String, Object> storage = invariantService.storageInfo();
        assertThat(String.valueOf(storage.get("invariantsFile"))).endsWith("invariants.json");
        assertThat(String.valueOf(storage.get("journalFile"))).endsWith("journal.jsonl");
        assertThat(String.valueOf(storage.get("invariantsFile"))).contains("day19-invariant-service-invariants");
    }
}
