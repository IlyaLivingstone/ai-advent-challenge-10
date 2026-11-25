package com.ilyalivingstone.aiadvent.day18.scheduler;

import static org.hamcrest.Matchers.containsString;
import static org.hamcrest.Matchers.notNullValue;
import static org.hamcrest.Matchers.nullValue;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/** REST API задач: CRUD, pause/resume, run-now, runs и status. */
@SpringBootTest(properties = {
        "app.agent.storage-dir=target/test-day18-scheduler-api-sessions",
        "app.memory.dir=target/test-day18-scheduler-api-memory",
        "app.invariants.dir=target/test-day18-scheduler-api-invariants",
        "app.profile.dir=target/test-day18-scheduler-api-profiles",
        "app.model-log.file=target/test-day18-scheduler-api-model-requests.jsonl",
        "app.scheduler.enabled=false",
        "app.scheduler.dir=target/test-day18-scheduler-api-data",
        "app.mcp.enabled=false",
        "app.mcp.auto-connect=false"
})
@AutoConfigureMockMvc
class SchedulerApiTest {

    @Autowired
    private MockMvc mockMvc;

    @Autowired
    private JsonMapper jsonMapper;

    @Test
    void taskCrudPauseResumeAndRunNow() throws Exception {
        String createBody = """
                {"name":"Датчик на складе","prompt":"Каждый час проверяй показания датчика и сообщай об аномалиях",
                 "scheduleType":"FIXED_DELAY","fixedDelaySeconds":3600,"timeZone":"Europe/Moscow",
                 "enabled":true,"reportEnabled":true,"reportCron":"0 0 * * * *","reportTimeZone":"Europe/Moscow"}
                """;
        MvcResult created = mockMvc.perform(post("/api/scheduler/tasks")
                        .contentType(MediaType.APPLICATION_JSON).content(createBody))
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.id", notNullValue()))
                .andExpect(jsonPath("$.prompt").value(containsString("показания датчика")))
                .andExpect(jsonPath("$.scheduleType").value("FIXED_DELAY"))
                .andExpect(jsonPath("$.fixedDelaySeconds").value(3600))
                .andExpect(jsonPath("$.enabled").value(true))
                .andExpect(jsonPath("$.reportEnabled").value(true))
                .andExpect(jsonPath("$.reportCron").value("0 0 * * * *"))
                .andExpect(jsonPath("$.status").value("IDLE"))
                .andExpect(jsonPath("$.nextRunAt", notNullValue()))
                .andReturn();
        String taskId = taskId(created);

        mockMvc.perform(get("/api/scheduler/tasks/{id}", taskId))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.id").value(taskId));

        mockMvc.perform(post("/api/scheduler/tasks/{id}/pause", taskId))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.enabled").value(false))
                .andExpect(jsonPath("$.nextRunAt").value(nullValue()));
        mockMvc.perform(post("/api/scheduler/tasks/{id}/resume", taskId))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.enabled").value(true))
                .andExpect(jsonPath("$.nextRunAt", notNullValue()));

        String updateBody = """
                {"name":"Датчик на складе v2","prompt":"Раз в минуту проверяй датчик",
                 "scheduleType":"FIXED_RATE","fixedRateSeconds":60,"timeZone":"Europe/Moscow","enabled":true}
                """;
        mockMvc.perform(put("/api/scheduler/tasks/{id}", taskId)
                        .contentType(MediaType.APPLICATION_JSON).content(updateBody))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.scheduleType").value("FIXED_RATE"))
                .andExpect(jsonPath("$.fixedRateSeconds").value(60))
                .andExpect(jsonPath("$.prompt").value("Раз в минуту проверяй датчик"));

        mockMvc.perform(post("/api/scheduler/tasks/{id}/run-now", taskId))
                .andExpect(status().isAccepted())
                .andExpect(jsonPath("$.taskId").value(taskId))
                .andExpect(jsonPath("$.runId", notNullValue()))
                .andExpect(jsonPath("$.note", containsString("Ручной запуск")));

        mockMvc.perform(delete("/api/scheduler/tasks/{id}", taskId))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.id").value(taskId));
        mockMvc.perform(get("/api/scheduler/tasks/{id}", taskId))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.code").value("NOT_FOUND"));
    }

    @Test
    void cronTaskIsValidatedAndScheduled() throws Exception {
        MvcResult created = mockMvc.perform(post("/api/scheduler/tasks")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"name":"Cron датчик","prompt":"Проверяй датчик каждые 5 минут",
                                 "scheduleType":"CRON","cron":"0 */5 * * * *","timeZone":"UTC","enabled":true}
                                """))
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.cron").value("0 */5 * * * *"))
                .andExpect(jsonPath("$.timeZone").value("UTC"))
                .andReturn();
        String taskId = taskId(created);

        mockMvc.perform(post("/api/scheduler/tasks")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"prompt":"bad","scheduleType":"CRON","cron":"not a cron","enabled":true}
                                """))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("INVALID_ARGUMENT"))
                .andExpect(jsonPath("$.error").value(containsString("cron")));

        mockMvc.perform(delete("/api/scheduler/tasks/{id}", taskId)).andExpect(status().isOk());
    }

    @Test
    void statusRunsAndReportsEndpointsAreAvailable() throws Exception {
        mockMvc.perform(get("/api/scheduler/status"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.scheduler.enabled").value(false))
                .andExpect(jsonPath("$.scheduler.started").value(false))
                .andExpect(jsonPath("$.scheduler.mcpAvailable").value(false))
                .andExpect(jsonPath("$.mcp.available").value(false));
        mockMvc.perform(get("/api/scheduler/runs"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.count").isNumber())
                .andExpect(jsonPath("$.runs").isArray());
        mockMvc.perform(get("/api/scheduler/reports"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.count").isNumber())
                .andExpect(jsonPath("$.reports").isArray());
        mockMvc.perform(get("/api/scheduler/mcp"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.serverEndpoint").value("/mcp"));
        mockMvc.perform(get("/api/scheduler/summary"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.count").isNumber())
                .andExpect(jsonPath("$.reports").isArray());
    }

    private String taskId(MvcResult result) throws Exception {
        JsonNode json = jsonMapper.readTree(result.getResponse().getContentAsString());
        return json.path("id").asString();
    }
}
