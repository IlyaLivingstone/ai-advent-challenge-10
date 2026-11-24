package com.ilyalivingstone.aiadvent.day17;

import static org.hamcrest.Matchers.containsString;
import static org.hamcrest.Matchers.hasItem;
import static org.hamcrest.Matchers.hasSize;
import static org.hamcrest.Matchers.not;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.jayway.jsonpath.JsonPath;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Instant;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;

@SpringBootTest(properties = {
        "app.agent.storage-dir=target/test-day17-memory-controller-sessions",
        "app.profile.dir=target/test-day17-memory-controller-profiles",
        "app.memory.dir=target/test-day17-memory-controller-memory",
        "app.invariants.dir=target/test-day17-memory-controller-invariants"
})
@AutoConfigureMockMvc
class MemoryControllerTest {

    private static final Path MEMORY_DIR = Path.of("target/test-day17-memory-controller-memory");

    private Instant t1;
    private Instant t2;
    private Instant t0;

    @Autowired
    private MockMvc mockMvc;

    @BeforeEach
    void resetMemory() throws Exception {
        Files.deleteIfExists(MEMORY_DIR.resolve("long-term-facts.json"));
        Files.deleteIfExists(MEMORY_DIR.resolve("memory-journal.jsonl"));
        Files.deleteIfExists(MEMORY_DIR.resolve("long-term.json"));
        t1 = Instant.now().plusSeconds(60);
        t2 = t1.plusSeconds(60);
        t0 = t1.minusSeconds(30);
    }

    @Test
    void factsJournalAndPoliciesExposeTypedStorage() throws Exception {
        mockMvc.perform(get("/api/agent/memory/facts"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.facts").isArray())
                .andExpect(jsonPath("$.activeCount").isNumber())
                .andExpect(jsonPath("$.policies").isArray())
                .andExpect(jsonPath("$.storage.formatVersion").value(2))
                .andExpect(jsonPath("$.storage.factsFile", containsString("long-term-facts.json")))
                .andExpect(jsonPath("$.storage.journalFile", containsString("memory-journal.jsonl")));

        mockMvc.perform(get("/api/agent/memory/policies"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.policies", hasSize(19)))
                .andExpect(jsonPath("$.policies[?(@.canonicalKey == 'project.deadline')].policy")
                        .value(hasItem("REPLACE")));

        mockMvc.perform(get("/api/agent/memory/journal").param("limit", "20"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.journal").isArray())
                .andExpect(jsonPath("$.limit").value(20));
    }

    @Test
    void upsertReplacesValueAndStaleTimestampReturnsConflict() throws Exception {
        mockMvc.perform(post("/api/agent/memory/upsert")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(upsertBody("срок", "15 февраля", t1)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("APPLIED"))
                .andExpect(jsonPath("$.fact.canonicalKey").value("project.deadline"))
                .andExpect(jsonPath("$.fact.policy").value("REPLACE"))
                .andExpect(jsonPath("$.journal.operation").value("REPLACE"));

        mockMvc.perform(post("/api/agent/memory/upsert")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(upsertBody("дедлайн", "20 февраля", t2)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("APPLIED"))
                .andExpect(jsonPath("$.previous.value").value("15 февраля"))
                .andExpect(jsonPath("$.journal.oldValue").value("15 февраля"))
                .andExpect(jsonPath("$.journal.newValue").value("20 февраля"))
                .andExpect(jsonPath("$.journal.timestamp").value(t2.toString()));

        mockMvc.perform(post("/api/agent/memory/upsert")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(upsertBody("срок", "1 февраля", t0)))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("stale-timestamp"))
                .andExpect(jsonPath("$.stateChanged").value(false))
                .andExpect(jsonPath("$.error", containsString("не может перезаписать более новую")));

        mockMvc.perform(get("/api/agent/memory/prompt"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.prompt", containsString("20 февраля")))
                .andExpect(jsonPath("$.prompt", not(containsString("15 февраля"))));
    }

    @Test
    void resolveReturnsStaleWithoutHttpConflict() throws Exception {
        mockMvc.perform(post("/api/agent/memory/upsert")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(upsertBody("статус", "в работе", t2)))
                .andExpect(status().isOk());

        mockMvc.perform(post("/api/agent/memory/resolve")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(upsertBody("статус", "отменено", t0)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("STALE"))
                .andExpect(jsonPath("$.applied").value(false))
                .andExpect(jsonPath("$.stateChanged").value(false))
                .andExpect(jsonPath("$.fact.value").value("в работе"));
    }

    @Test
    void cleanupEndpointClearsWorkingAndTemporaryFacts() throws Exception {
        String sessionId = createSession();

        mockMvc.perform(post("/api/agent/memory/entry")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"sessionId\":\"" + sessionId
                                + "\",\"layer\":\"WORKING\",\"key\":\"task.goal\",\"value\":\"Проверить\"}"))
                .andExpect(status().isOk());

        mockMvc.perform(post("/api/agent/memory/upsert")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(upsertBody("task.blocker", "ждём доступ", t1)))
                .andExpect(status().isOk());

        mockMvc.perform(post("/api/agent/memory/cleanup")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"sessionId\":\"" + sessionId + "\",\"reason\":\"тест cleanup\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("CLEANED"))
                .andExpect(jsonPath("$.clearedWorkingKeys", hasItem("task.goal")))
                .andExpect(jsonPath("$.journal").isArray())
                .andExpect(jsonPath("$.journal[?(@.operation == 'CLEANUP')].sessionId")
                        .value(hasItem(sessionId)));

        mockMvc.perform(get("/api/agent/memory").param("sessionId", sessionId))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.working.entries").isEmpty());

        mockMvc.perform(get("/api/agent/memory/facts").param("activeOnly", "true"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.facts[?(@.canonicalKey == 'task.blocker')]").isEmpty());
    }

    private String createSession() throws Exception {
        String body = mockMvc.perform(post("/api/agent/sessions"))
                .andExpect(status().isOk())
                .andReturn().getResponse().getContentAsString();
        return JsonPath.read(body, "$.sessionId");
    }

    private String upsertBody(String key, String value, Instant timestamp) {
        return "{\"key\":\"" + key + "\",\"value\":\"" + value
                + "\",\"source\":\"API:test\",\"reason\":\"тест\",\"timestamp\":\""
                + timestamp + "\"}";
    }
}
