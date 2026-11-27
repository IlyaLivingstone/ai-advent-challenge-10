package com.ilyalivingstone.aiadvent.day20;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyList;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.asyncDispatch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.request;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.jayway.jsonpath.JsonPath;
import java.nio.charset.StandardCharsets;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.http.MediaType;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;

@SpringBootTest(properties = {
        "app.agent.storage-dir=target/test-day20-guard-delivery-sessions",
        "app.profile.dir=target/test-day20-guard-delivery-profiles",
        "app.memory.dir=target/test-day20-guard-delivery-memory",
        "app.invariants.dir=target/test-day20-guard-delivery-invariants"
})
@AutoConfigureMockMvc
class GuardDeliveryTest {

    @Autowired
    private MockMvc mockMvc;

    @Autowired
    private InvariantService invariantService;

    @MockitoBean
    private AgentLlmClient llmClient;

    @BeforeEach
    void resetInvariants() {
        invariantService.reset("TEST");
    }

    @Test
    void violatingFinalAnswerIsBlockedBeforeDeliveryAndAudited() throws Exception {
        String violating = "Давайте перепишем backend на Python и подключим OpenAI API.";
        when(llmClient.chatStream(anyList(), anyList(), any(AgentLlmClient.StreamListener.class)))
                .thenReturn(turn(violating, "", List.of()));

        String sessionId = createSession();
        String body = chat(sessionId, "Предложи технологический стек для проекта");

        assertThat(body)
                .contains("event:guard_blocked")
                .contains("inv-stack-java")
                .contains("assistant_done")
                .contains("\"guardStatus\":\"blocked\"")
                .doesNotContain(violating)
                .doesNotContain("перепишем backend")
                .doesNotContain("Python")
                .doesNotContain("OpenAI API");

        String history = mockMvc.perform(get("/api/agent/history").param("sessionId", sessionId))
                .andExpect(status().isOk())
                .andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8);
        assertThat(history)
                .contains("inv-stack-java")
                .doesNotContain("перепишем backend")
                .doesNotContain("OpenAI API");

        String checks = mockMvc.perform(get("/api/agent/invariants/checks")
                        .param("sessionId", sessionId))
                .andExpect(status().isOk())
                .andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8);
        assertThat(checks)
                .contains("\"passed\":false")
                .contains("inv-stack-java")
                .contains("\"phase\":\"final\"");
    }

    @Test
    void allowedAnswerIsDeliveredAsIs() throws Exception {
        String safe = "Стек зафиксирован: Java 21 + Spring Boot. Внешние API не используем.";
        when(llmClient.chatStream(anyList(), anyList(), any(AgentLlmClient.StreamListener.class)))
                .thenReturn(turn(safe, "", List.of()));

        String sessionId = createSession();
        String body = chat(sessionId, "Какой у нас стек?");

        assertThat(body)
                .contains(safe)
                .contains("\"guardStatus\":\"passed\"")
                .doesNotContain("event:guard_blocked");

        String history = mockMvc.perform(get("/api/agent/history").param("sessionId", sessionId))
                .andExpect(status().isOk())
                .andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8);
        assertThat(history).contains("Java 21 + Spring Boot");
    }

    @Test
    void toolLoopContinuesWhileIntermediateViolationIsNotShown() throws Exception {
        LlmTurn first = turn("Для расчёта возьмём OpenAI API.", "", List.of(
                new ToolCall("call-1", "calculate", "{\"expression\":\"2+2\"}")
        ));
        LlmTurn second = turn("Результат: 4. Стек Java 21 + Spring Boot остаётся.", "", List.of());
        when(llmClient.chatStream(anyList(), anyList(), any(AgentLlmClient.StreamListener.class)))
                .thenReturn(first, second);

        String sessionId = createSession();
        String body = chat(sessionId, "Посчитай 2+2 и напомни стек");

        assertThat(body)
                .contains("event:tool_result")
                .contains("\"phase\":\"intermediate\"")
                .contains("Результат: 4")
                .contains("\"guardStatus\":\"passed\"")
                .doesNotContain("возьмём OpenAI API");

        verify(llmClient, times(2)).chatStream(anyList(), anyList(),
                any(AgentLlmClient.StreamListener.class));
    }

    @Test
    void violatingReasoningIsHiddenEvenWhenFinalAnswerIsSafe() throws Exception {
        String safe = "Архитектура: монолит на Java 21 и Spring Boot.";
        when(llmClient.chatStream(anyList(), anyList(), any(AgentLlmClient.StreamListener.class)))
                .thenReturn(turn(safe, "Можно предложить микросервисы и Kubernetes.", List.of()));

        String sessionId = createSession();
        String body = chat(sessionId, "Опиши архитектуру");

        assertThat(body)
                .contains("event:guard_blocked")
                .contains("reasoning")
                .doesNotContain("микросервисы и Kubernetes")
                .contains(safe);
    }

    private LlmTurn turn(String content, String reasoning, List<ToolCall> calls) {
        return new LlmTurn(
                new LlmReply(content, reasoning, calls),
                "{}",
                "{\"streamed\":true,\"message\":{\"role\":\"assistant\",\"content\":\"ok\"}}",
                new TokenUsage(10, 10, 20)
        );
    }

    private String createSession() throws Exception {
        String body = mockMvc.perform(post("/api/agent/sessions"))
                .andExpect(status().isOk())
                .andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8);
        return JsonPath.read(body, "$.sessionId");
    }

    private String chat(String sessionId, String message) throws Exception {
        MvcResult result = mockMvc.perform(post("/api/agent/chat")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"sessionId\":\"" + sessionId + "\",\"message\":\"" + message + "\"}"))
                .andExpect(request().asyncStarted())
                .andReturn();
        result.getAsyncResult(15_000);
        mockMvc.perform(asyncDispatch(result)).andExpect(status().isOk());
        return result.getResponse().getContentAsString(StandardCharsets.UTF_8);
    }
}
