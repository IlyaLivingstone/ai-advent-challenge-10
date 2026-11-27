package com.ilyalivingstone.aiadvent.day20;

import static org.hamcrest.Matchers.containsString;
import static org.hamcrest.Matchers.hasSize;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.jayway.jsonpath.JsonPath;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;

@SpringBootTest(properties = {
        "app.agent.storage-dir=target/test-day20-invariant-controller-sessions",
        "app.profile.dir=target/test-day20-invariant-controller-profiles",
        "app.memory.dir=target/test-day20-invariant-controller-memory",
        "app.invariants.dir=target/test-day20-invariant-controller-invariants"
})
@AutoConfigureMockMvc
class InvariantControllerTest {

    @Autowired
    private MockMvc mockMvc;

    @Autowired
    private InvariantService invariantService;

    @BeforeEach
    void resetInvariants() {
        invariantService.reset("TEST");
    }

    @Test
    void listReturnsInvariantsTypesAndDedicatedStorage() throws Exception {
        mockMvc.perform(get("/api/agent/invariants"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.invariants", hasSize(5)))
                .andExpect(jsonPath("$.activeCount").value(4))
                .andExpect(jsonPath("$.totalCount").value(5))
                .andExpect(jsonPath("$.types", hasSize(4)))
                .andExpect(jsonPath("$.types[0].code").value("architecture"))
                .andExpect(jsonPath("$.invariants[0].id").value("inv-architecture-monolith"))
                .andExpect(jsonPath("$.invariants[0].active").value(true))
                .andExpect(jsonPath("$.invariants[0].version").value(1))
                .andExpect(jsonPath("$.storage.invariantsFile", containsString("invariants.json")))
                .andExpect(jsonPath("$.storage.journalFile", containsString("journal.jsonl")));
    }

    @Test
    void explicitChangeRecordsDiffInAppendOnlyJournal() throws Exception {
        int beforeTotal = journalTotal();
        int version = versionOf("inv-stack-java");
        String oldValue = valueOf("inv-stack-java");

        mockMvc.perform(post("/api/agent/invariants/change")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"id\":\"inv-stack-java\",\"expectedVersion\":" + version
                                + ",\"value\":\"Java 21 + Spring Boot; только JVM\",\"source\":\"API:test\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("updated"))
                .andExpect(jsonPath("$.invariant.version").value(version + 1))
                .andExpect(jsonPath("$.invariant.value").value("Java 21 + Spring Boot; только JVM"))
                .andExpect(jsonPath("$.change.action").value("UPDATE"))
                .andExpect(jsonPath("$.change.oldValue").value(oldValue))
                .andExpect(jsonPath("$.change.newValue").value("Java 21 + Spring Boot; только JVM"))
                .andExpect(jsonPath("$.change.oldVersion").value(version))
                .andExpect(jsonPath("$.change.newVersion").value(version + 1))
                .andExpect(jsonPath("$.change.source").value("API:test"));

        mockMvc.perform(get("/api/agent/invariants/journal"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.total").value(beforeTotal + 1))
                .andExpect(jsonPath("$.journal[0].invariantId").value("inv-stack-java"))
                .andExpect(jsonPath("$.journal[0].oldValue").value(oldValue))
                .andExpect(jsonPath("$.journal[0].newValue").value("Java 21 + Spring Boot; только JVM"))
                .andExpect(jsonPath("$.journal[0].source").value("API:test"));
    }

    @Test
    void activeToggleIsJournaledWithOldAndNewActive() throws Exception {
        int version = versionOf("inv-deployment-on-prem");
        mockMvc.perform(post("/api/agent/invariants/change")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"id\":\"inv-deployment-on-prem\",\"expectedVersion\":" + version
                                + ",\"active\":true,\"source\":\"UI\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.invariant.active").value(true))
                .andExpect(jsonPath("$.change.action").value("ACTIVATE"))
                .andExpect(jsonPath("$.change.oldActive").value(false))
                .andExpect(jsonPath("$.change.newActive").value(true))
                .andExpect(jsonPath("$.invariants[4].active").value(true));
    }

    @Test
    void staleVersionReturnsConflictAndKeepsState() throws Exception {
        int version = versionOf("inv-external-api-ban");
        String value = valueOf("inv-external-api-ban");
        int journalBefore = journalTotal();

        mockMvc.perform(post("/api/agent/invariants/change")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"id\":\"inv-external-api-ban\",\"expectedVersion\":" + (version + 7)
                                + ",\"value\":\"новое значение\"}"))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.error", containsString("Конфликт версий")))
                .andExpect(jsonPath("$.code").value("version-conflict"))
                .andExpect(jsonPath("$.expectedVersion").value(version + 7))
                .andExpect(jsonPath("$.actualVersion").value(version))
                .andExpect(jsonPath("$.stateChanged").value(false));

        org.assertj.core.api.Assertions.assertThat(valueOf("inv-external-api-ban")).isEqualTo(value);
        org.assertj.core.api.Assertions.assertThat(versionOf("inv-external-api-ban")).isEqualTo(version);
        org.assertj.core.api.Assertions.assertThat(journalTotal()).isEqualTo(journalBefore);
    }

    @Test
    void validationErrorsDoNotChangeInvariants() throws Exception {
        int journalBefore = journalTotal();

        mockMvc.perform(post("/api/agent/invariants/change")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"id\":\"inv-stack-java\",\"value\":\"   \"}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("empty-value"))
                .andExpect(jsonPath("$.stateChanged").value(false));

        mockMvc.perform(post("/api/agent/invariants/change")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"id\":\"unknown\",\"value\":\"x\"}"))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.code").value("invariant-not-found"))
                .andExpect(jsonPath("$.stateChanged").value(false));

        mockMvc.perform(post("/api/agent/invariants/change")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"id\":\"inv-stack-java\"}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("no-fields"));

        mockMvc.perform(post("/api/agent/invariants/change")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"id\":\"inv-stack-java\",\"value\":\"Java 21\",\"active\":true}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.change.action").value("UPDATE"));
        org.assertj.core.api.Assertions.assertThat(journalTotal()).isEqualTo(journalBefore + 1);
    }

    @Test
    void resetRestoresSeedValuesAndRecordsDiff() throws Exception {
        int version = versionOf("inv-external-api-ban");
        String seedValue = valueOf("inv-external-api-ban");
        mockMvc.perform(post("/api/agent/invariants/change")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"id\":\"inv-external-api-ban\",\"expectedVersion\":" + version
                                + ",\"value\":\"Внешние API разрешены\",\"source\":\"API\"}"))
                .andExpect(status().isOk());

        mockMvc.perform(post("/api/agent/invariants/reset")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"source\":\"API:reset\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("reset"))
                .andExpect(jsonPath("$.changed").value(1))
                .andExpect(jsonPath("$.changes[0].action").value("RESET"))
                .andExpect(jsonPath("$.changes[0].oldValue").value("Внешние API разрешены"))
                .andExpect(jsonPath("$.changes[0].newValue").value(seedValue));

        org.assertj.core.api.Assertions.assertThat(valueOf("inv-external-api-ban")).isEqualTo(seedValue);
        mockMvc.perform(get("/api/agent/invariants/journal"))
                .andExpect(jsonPath("$.journal[0].action").value("RESET"))
                .andExpect(jsonPath("$.journal[0].source").value("API:reset"));
    }

    @Test
    void checkEndpointBlocksViolationAndStoresAudit() throws Exception {
        String sessionId = "check-session-" + java.util.UUID.randomUUID();
        String blockedBody = mockMvc.perform(post("/api/agent/invariants/check")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"text\":\"Давайте используем OpenAI API.\",\"sessionId\":\"" + sessionId + "\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.passed").value(false))
                .andExpect(jsonPath("$.violations[0].invariantId").value("inv-external-api-ban"))
                .andExpect(jsonPath("$.violations[0].type").value("external_api"))
                .andExpect(jsonPath("$.safeAnswer", containsString("inv-external-api-ban")))
                .andExpect(jsonPath("$.safeAnswer").value(org.hamcrest.Matchers.not(
                        containsString("Давайте используем OpenAI API"))))
                .andExpect(jsonPath("$.checkId").isNotEmpty())
                .andReturn().getResponse().getContentAsString(java.nio.charset.StandardCharsets.UTF_8);
        org.assertj.core.api.Assertions.assertThat(blockedBody)
                .doesNotContain("Давайте используем OpenAI API")
                .doesNotContain("\"matched\"")
                .contains("answerHash");

        mockMvc.perform(post("/api/agent/invariants/check")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"text\":\"Стек зафиксирован: Java 21 + Spring Boot.\",\"sessionId\":\"" + sessionId + "\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.passed").value(true))
                .andExpect(jsonPath("$.violations", hasSize(0)));

        String checksBody = mockMvc.perform(get("/api/agent/invariants/checks")
                        .param("sessionId", sessionId))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.checks", hasSize(2)))
                .andExpect(jsonPath("$.blockedCount").value(1))
                .andReturn().getResponse().getContentAsString(java.nio.charset.StandardCharsets.UTF_8);
        org.assertj.core.api.Assertions.assertThat(checksBody)
                .doesNotContain("Давайте используем OpenAI API")
                .doesNotContain("\"matched\"")
                .contains("answerHash");
    }

    @Test
    void checkEndpointValidatesEmptyText() throws Exception {
        mockMvc.perform(post("/api/agent/invariants/check")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"text\":\"  \"}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("empty-text"));
    }

    private int versionOf(String id) throws Exception {
        String body = mockMvc.perform(get("/api/agent/invariants"))
                .andReturn().getResponse().getContentAsString();
        List<Integer> versions = JsonPath.read(body,
                "$.invariants[?(@.id=='" + id + "')].version");
        return versions.getFirst();
    }

    private String valueOf(String id) throws Exception {
        String body = mockMvc.perform(get("/api/agent/invariants"))
                .andReturn().getResponse().getContentAsString();
        List<String> values = JsonPath.read(body,
                "$.invariants[?(@.id=='" + id + "')].value");
        return values.getFirst();
    }

    private int journalTotal() throws Exception {
        String body = mockMvc.perform(get("/api/agent/invariants/journal"))
                .andReturn().getResponse().getContentAsString();
        return JsonPath.read(body, "$.total");
    }
}
