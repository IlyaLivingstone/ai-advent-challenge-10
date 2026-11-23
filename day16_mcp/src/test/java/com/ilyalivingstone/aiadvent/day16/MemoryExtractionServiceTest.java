package com.ilyalivingstone.aiadvent.day16;

import static org.assertj.core.api.Assertions.assertThat;

import java.nio.file.Path;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import tools.jackson.databind.json.JsonMapper;

class MemoryExtractionServiceTest {

    @TempDir
    Path directory;

    private JsonMapper jsonMapper;
    private MemoryRuleRegistry registry;
    private MemoryStore store;
    private MemoryExtractionService service;

    @BeforeEach
    void setUp() {
        jsonMapper = JsonMapper.builder().build();
        registry = new MemoryRuleRegistry();
        store = new MemoryStore(jsonMapper, registry, directory.toString());
        AgentLlmClient client = new AgentLlmClient(jsonMapper, "https://api.deepseek.com", "", "deepseek-flash");
        service = new MemoryExtractionService(client, store, new MemoryRuleStore(jsonMapper, directory.toString()),
                new MemoryHeuristicExtractor(), registry, jsonMapper);
    }

    @Test
    void deterministicExtractionGoesThroughCanonicalizationEvenWithoutModel() throws Exception {
        AgentSession session = new AgentSession("session", List.of(), 1000);
        Thread.sleep(5);

        service.extract(session, "Срок проекта сдвинут на 20 декабря. "
                + "Статус проекта изменён на «в проверке». "
                + "Решение: используем Spring Boot.");

        assertThat(store.longTerm()).containsEntry("project.deadline", "20 декабря")
                .containsEntry("project.status", "в проверке");
        assertThat(store.longTerm().get("project.decisions")).contains("используем Spring Boot");
        assertThat(store.longTerm()).doesNotContainKey("срок");
        assertThat(store.promptBlock()).contains("20 декабря").doesNotContain("15 декабря");
    }

    @Test
    void doneStageDoesNotRefillWorkingOrTemporaryFacts() throws Exception {
        AgentSession session = new AgentSession("done-session", List.of(), 1000);
        session.taskState(TaskState.forStage(TaskStage.DONE));
        session.working().put("stale", "должно исчезнуть");

        MemoryExtractionService doneService = serviceWithResponse("""
                {"working":{"task.goal":"снова наполнить","task.nextStep":"ещё шаг"},
                 "longTerm":{"временный факт":"не возвращать","task.blocker":"не возвращать",
                             "статус":"готово","решение":"после done можно"}}
                """);
        Thread.sleep(5);

        doneService.extract(session, "Задача: проверка после done. Временный факт: не возвращать.");

        assertThat(session.working()).isEmpty();
        assertThat(store.activeFacts())
                .noneMatch(fact -> fact.policy() == MemoryPolicy.DELETE_ON_DONE);
        assertThat(store.longTerm()).containsEntry("project.status", "готово");
        assertThat(store.longTerm().get("project.decisions")).contains("после done можно");
        assertThat(store.promptBlock()).doesNotContain("не возвращать");
    }

    @Test
    void activeStageStillFillsWorkingAndTemporaryFacts() throws Exception {
        AgentSession session = new AgentSession("active-session", List.of(), 1000);
        session.taskState(TaskState.forStage(TaskStage.PLANNING));

        MemoryExtractionService activeService = serviceWithResponse("""
                {"working":{"task.goal":"выполнить задачу"},
                 "longTerm":{"временный факт":"нужен стенд"}}
                """);
        Thread.sleep(5);

        activeService.extract(session, "Задача: выполнить. Временный факт: нужен стенд.");

        assertThat(session.working()).containsEntry("task.goal", "выполнить задачу");
        assertThat(store.activeFacts())
                .anyMatch(fact -> fact.policy() == MemoryPolicy.DELETE_ON_DONE
                        && fact.value().equals("нужен стенд"));
    }

    private MemoryExtractionService serviceWithResponse(String response) {
        AgentLlmClient client = new StubLlmClient(jsonMapper, response);
        return new MemoryExtractionService(client, store, new MemoryRuleStore(jsonMapper, directory.toString()),
                new MemoryHeuristicExtractor(), registry, jsonMapper);
    }

    private static final class StubLlmClient extends AgentLlmClient {
        private final String response;

        private StubLlmClient(JsonMapper jsonMapper, String response) {
            super(jsonMapper, "https://api.deepseek.com", "", "deepseek-flash");
            this.response = response;
        }

        @Override
        public LlmTurn chat(List<Map<String, Object>> messages, List<ToolDefinition> tools) {
            return new LlmTurn(new LlmReply(response, "", List.of()), "{}", "{}", TokenUsage.empty());
        }
    }
}
