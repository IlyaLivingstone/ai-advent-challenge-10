package com.ilyalivingstone.aiadvent.day16;

import static org.assertj.core.api.Assertions.assertThat;

import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;

@SpringBootTest(properties = {
        "app.agent.storage-dir=target/test-day16-memory-service-sessions",
        "app.profile.dir=target/test-day16-memory-service-profiles",
        "app.memory.dir=target/test-day16-memory-service-memory",
        "app.invariants.dir=target/test-day16-memory-service-invariants"
})
class AgentServiceMemoryTest {

    private static final Path MEMORY_DIR = Path.of("target/test-day16-memory-service-memory");

    private Instant t1;
    private Instant t2;

    @Autowired
    private AgentService agentService;

    @Autowired
    private MemoryStore memoryStore;

    @Autowired
    private SessionStore sessionStore;

    @BeforeEach
    void resetMemory() throws Exception {
        Files.deleteIfExists(MEMORY_DIR.resolve("long-term-facts.json"));
        Files.deleteIfExists(MEMORY_DIR.resolve("memory-journal.jsonl"));
        Files.deleteIfExists(MEMORY_DIR.resolve("long-term.json"));
        t1 = Instant.now().plusSeconds(60);
        t2 = t1.plusSeconds(60);
    }

    @Test
    void doneClearsWorkingAndDeleteOnDoneButKeepsLongTerm() {
        String sessionId = agentService.createSession();
        agentService.putMemory(sessionId, MemoryLayer.WORKING, "task.goal", "Проверить память");
        agentService.putMemory(sessionId, MemoryLayer.WORKING, "task.nextStep", "Перейти в done");
        agentService.upsertMemory(new MemoryStore.UpsertCommand("task.blocker", null,
                "ждём доступ", null, null, "TEST", "временный блокер", t1));
        agentService.upsertMemory(new MemoryStore.UpsertCommand("статус", null,
                "готово к проверке", null, null, "TEST", "статус проекта", t1));

        agentService.transitionTask(sessionId, TaskStage.EXECUTION, "Сделать шаг");
        agentService.transitionTask(sessionId, TaskStage.VALIDATION, "Проверить");
        agentService.transitionTask(sessionId, TaskStage.DONE, null);

        assertThat(agentService.taskState(sessionId).state().stage()).isEqualTo(TaskStage.DONE);
        assertThat(agentService.agentSession(sessionId).working()).isEmpty();
        assertThat(sessionStore.load(sessionId).working()).isEmpty();
        assertThat(agentService.memoryFacts(false))
                .noneMatch(fact -> fact.active() && fact.canonicalKey().equals("task.blocker"));
        assertThat(agentService.memoryFacts(false))
                .anyMatch(fact -> fact.active() && fact.canonicalKey().equals("project.status")
                        && fact.value().equals("готово к проверке"));

        List<MemoryJournalEntry> journal = agentService.memoryJournal(50);
        assertThat(journal).anyMatch(entry -> entry.operation().equals("CLEANUP")
                && sessionId.equals(entry.sessionId()));
        assertThat(journal).anyMatch(entry -> entry.operation().equals("DELETE")
                && entry.scope() == MemoryScope.WORKING && sessionId.equals(entry.sessionId()));
        assertThat(journal).anyMatch(entry -> entry.operation().equals("DELETE")
                && entry.canonicalKey().equals("task.blocker"));
    }

    @Test
    void longTermPromptBlockContainsOnlyActualValue() {
        String sessionId = agentService.createSession();
        agentService.putMemory(sessionId, MemoryLayer.WORKING, "task.goal", "Проверить prompt");
        agentService.upsertMemory(new MemoryStore.UpsertCommand("срок", null,
                "15 января", null, null, "TEST", "первый срок", t1));
        agentService.upsertMemory(new MemoryStore.UpsertCommand("дедлайн", null,
                "25 января", null, null, "TEST", "срок сдвинут", t2));

        String prompt = memoryStore.promptBlock();
        assertThat(prompt).contains("25 января").doesNotContain("15 января");
        assertThat(agentService.memoryPromptBlock()).isEqualTo(prompt);

        List<String> systemBlocks = agentService.contextFor(agentService.agentSession(sessionId)).stream()
                .filter(message -> "system".equals(message.get("role")))
                .<String>map(message -> String.valueOf(message.get("content")))
                .toList();
        assertThat(systemBlocks).anyMatch(text -> text.contains("25 января"));
        assertThat(systemBlocks).noneMatch(text -> text.contains("15 января"));
    }

    @Test
    void memoryViewExposesFactsJournalRulesAndStorage() {
        String sessionId = agentService.createSession();
        Map<String, Object> view = agentService.memoryView(sessionId);

        assertThat(view).containsKeys("shortTerm", "working", "longTerm", "facts", "journal",
                "policies", "rules", "storage");
        assertThat(view.get("facts")).isInstanceOf(List.class);
        assertThat(view.get("journal")).isInstanceOf(List.class);
        assertThat(view.get("policies")).isInstanceOf(List.class);
        @SuppressWarnings("unchecked")
        Map<String, Object> longTermView = (Map<String, Object>) view.get("longTerm");
        assertThat(longTermView).containsKeys("entries", "facts", "prompt",
                "activeCount", "totalCount");
        @SuppressWarnings("unchecked")
        Map<String, Object> workingView = (Map<String, Object>) view.get("working");
        assertThat(workingView).containsKeys("entries", "enabled");
    }

    @Test
    void extractedFactsGoThroughCanonicalKeyAndConflictResolution() {
        MemoryStore.UpsertResult first = memoryStore.upsert(new MemoryStore.UpsertCommand(
                "версия", null, "1.0", null, null, "TEST", "извлечение", t1));
        assertThat(first.fact().canonicalKey()).isEqualTo("project.version");

        List<MemoryStore.UpsertResult> results = memoryStore.applyExtracted(
                Map.of("версия проекта", "2.0"), "TEST", "автоизвлечение", t2);
        assertThat(results).singleElement().satisfies(result -> {
            assertThat(result.status()).isEqualTo("APPLIED");
            assertThat(result.fact().canonicalKey()).isEqualTo("project.version");
            assertThat(result.journal().oldValue()).isEqualTo("1.0");
            assertThat(result.journal().newValue()).isEqualTo("2.0");
        });
        assertThat(memoryStore.longTerm()).containsEntry("project.version", "2.0");
        assertThat(memoryStore.longTerm()).doesNotContainKey("версия");
    }
}
