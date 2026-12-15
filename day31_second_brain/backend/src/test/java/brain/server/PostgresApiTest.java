package brain.server;

import brain.BrainApplication;
import brain.Knowledge;
import brain.api.*;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.servlet.http.Cookie;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.TestInstance;
import org.springframework.boot.builder.SpringApplicationBuilder;
import org.springframework.context.ConfigurableApplicationContext;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.context.annotation.Primary;
import org.springframework.core.env.MapPropertySource;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.web.context.WebApplicationContext;
import org.testcontainers.DockerClientFactory;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.utility.DockerImageName;
import static org.junit.jupiter.api.Assertions.*;
import static org.junit.jupiter.api.Assumptions.assumeTrue;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

@TestInstance(TestInstance.Lifecycle.PER_CLASS)
class PostgresApiTest {
    private static final String API = "/api/v1";
    private static final String INVITE = "synthetic-test-invite";
    private ConfigurableApplicationContext context;
    private PostgreSQLContainer<?> pg;
    private MockMvc mvc;
    private ObjectMapper json;
    private JdbcTemplate db;
    private JobTransactions jobs;

    @BeforeAll void start() {
        String url = System.getenv("DAY31_TEST_DB_URL");
        String user = System.getenv("DAY31_TEST_DB_USERNAME");
        String password = System.getenv("DAY31_TEST_DB_PASSWORD");
        if (url == null || url.isBlank()) {
            boolean available = DockerClientFactory.instance().isDockerAvailable();
            if ("true".equalsIgnoreCase(System.getenv("DAY31_REQUIRE_POSTGRES_TESTS"))) assertTrue(available, "No disposable PostgreSQL available");
            assumeTrue(available, "Docker unavailable; configure disposable DAY31_TEST_DB_URL explicitly");
            pg = new PostgreSQLContainer<>(DockerImageName.parse("pgvector/pgvector:pg16").asCompatibleSubstituteFor("postgres"));
            pg.start();
            url = pg.getJdbcUrl();
            user = pg.getUsername();
            password = pg.getPassword();
        } else {
            assertTrue(url.matches("jdbc:postgresql://(?:127\\.0\\.0\\.1|localhost):[0-9]+/brain_backend_test"),
                    "External integration database must be a dedicated loopback brain_backend_test database");
            assertNotNull(user);
        }
        var props = Map.<String, Object>of("spring.datasource.url", url, "spring.datasource.username", user,
                "spring.datasource.password", password == null ? "" : password,
                "brain.invite", INVITE, "brain.version", "backend-it", "brain.worker.enabled", "false", "server.port", "0");
        context = new SpringApplicationBuilder(BrainApplication.class, TestConfig.class)
                .initializers(ctx -> ctx.getEnvironment().getPropertySources().addFirst(new MapPropertySource("backend-it", props)))
                .run();
        mvc = MockMvcBuilders.webAppContextSetup((WebApplicationContext) context)
                .addFilters(context.getBean("springSecurityFilterChain", jakarta.servlet.Filter.class)).build();
        json = context.getBean(ObjectMapper.class);
        db = context.getBean(JdbcTemplate.class);
        jobs = context.getBean(JobTransactions.class);
    }

    @AfterAll void stop() {
        if (context != null) context.close();
        if (pg != null) pg.stop();
    }

    @Configuration(proxyBeanMethods = false)
    static class TestConfig {
        @Primary @Bean Knowledge testKnowledge(JdbcTemplate db) {
            return new Knowledge() {
                @Override public Enrichment process(UUID owner, Note note) { throw new UnsupportedOperationException(); }
                @Override public void forget(UUID owner, UUID id) {
                    db.update("INSERT INTO backend_test_forget(owner_id,note_id) VALUES(?,?)", owner, id);
                }
                @Override public List<Hit> search(UUID owner, Search req) { return List.of(); }
                @Override public List<Hit> related(UUID owner, UUID id) { return List.of(); }
                @Override public List<ChatMessage> history(UUID owner, UUID threadId) { return List.of(); }
                @Override public void chat(UUID owner, Question req, java.util.function.Consumer<StreamEvent> emit,
                        java.util.function.BooleanSupplier cancelled) {
                    emit.accept(new StreamEvent(EventType.delta, "ответ", null, null));
                }
            };
        }
    }

    @Test void browserAndAndroidSessionsRotateAndRevoke() throws Exception {
        mvc.perform(get(API + "/health")).andExpect(status().isOk()).andExpect(jsonPath("$.version").value("backend-it"));
        mvc.perform(get(API + "/sync").param("after", "0")).andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.code").value("unauthorized"));
        var email = UUID.randomUUID() + "@example.invalid";
        var register = new Register(email, "synthetic_password", INVITE);
        auth("register", "android", new Register(email, "synthetic_password", "wrong")).andExpect(status().isForbidden());
        var result = mvc.perform(request(post(API + "/auth/register"), register).header("X-Client", "web").secure(true))
                .andExpect(status().isOk()).andExpect(jsonPath("$.refreshToken").doesNotExist()).andReturn().getResponse();
        String cookieHeader = result.getHeader("Set-Cookie");
        assertNotNull(cookieHeader);
        assertTrue(cookieHeader.contains("Secure") && cookieHeader.contains("HttpOnly") && cookieHeader.contains("SameSite=Strict")
                && cookieHeader.contains("Path=/api/v1/auth"));
        var initial = parse(result.getContentAsString());
        var webCookie = new Cookie("brain_refresh", cookieHeader.split(";")[0].split("=", 2)[1]);
        auth("refresh", "android", new Refresh(webCookie.getValue())).andExpect(status().isUnauthorized());
        var rotated = mvc.perform(request(post(API + "/auth/refresh"), Map.of()).header("X-Client", "web").cookie(webCookie))
                .andExpect(status().isOk()).andReturn().getResponse();
        assertNotEquals(initial.path("accessToken").asText(), parse(rotated.getContentAsString()).path("accessToken").asText());
        mvc.perform(bearer(get(API + "/sync").param("after", "0"), initial)).andExpect(status().isUnauthorized());
        mvc.perform(request(post(API + "/auth/refresh"), Map.of()).header("X-Client", "web").cookie(webCookie))
                .andExpect(status().isUnauthorized());
        var newWebCookie = new Cookie("brain_refresh", rotated.getHeader("Set-Cookie").split(";")[0].split("=", 2)[1]);
        mvc.perform(request(post(API + "/auth/logout"), Map.of()).header("X-Client", "web").cookie(newWebCookie))
                .andExpect(status().isOk()).andExpect(header().string("Set-Cookie", org.hamcrest.Matchers.containsString("Max-Age=0")));
        mvc.perform(bearer(get(API + "/sync").param("after", "0"), parse(rotated.getContentAsString())))
                .andExpect(status().isUnauthorized());
        var mobile = value(auth("login", "android", new Login(email, register.password())).andExpect(status().isOk()));
        var mobileNext = value(auth("refresh", "android", new Refresh(mobile.path("refreshToken").asText())).andExpect(status().isOk()));
        auth("refresh", "android", new Refresh(mobile.path("refreshToken").asText())).andExpect(status().isUnauthorized());
        auth("logout", "android", new Refresh(mobileNext.path("refreshToken").asText())).andExpect(status().isOk());
        mvc.perform(bearer(get(API + "/sync").param("after", "0"), mobileNext)).andExpect(status().isUnauthorized());
    }

    @Test void idempotencyConflictsOwnerIsolationAndTombstone() throws Exception {
        forgetTable();
        var owner = account(); var other = account();
        var id = UUID.randomUUID(); var key = UUID.randomUUID();
        var body = write(0, true, "данные теста");
        save(owner, id, key, body).andExpect(status().isOk()).andExpect(jsonPath("$.status").value("PRIVATE"));
        save(other, UUID.randomUUID(), key, body).andExpect(status().isOk()); // key scope is owner
        save(other, id, UUID.randomUUID(), body).andExpect(status().isNotFound());
        mvc.perform(bearer(get(note(id)), other)).andExpect(status().isNotFound());
        mvc.perform(bearer(get(note(id) + "/related"), other)).andExpect(status().isNotFound());
        save(owner, id, key, body).andExpect(status().isOk()).andExpect(jsonPath("$.version").value(1));
        save(owner, id, key, write(0, true, "другой текст")).andExpect(status().isConflict())
                .andExpect(jsonPath("$.current.text").value(body.text()));
        save(owner, id, UUID.randomUUID(), write(0, true, "черновик")).andExpect(status().isConflict());
        var revised = write(1, true, "новый текст");
        save(owner, id, UUID.randomUUID(), revised).andExpect(status().isOk()).andExpect(jsonPath("$.version").value(2));
        save(owner, id, key, body).andExpect(status().isOk()).andExpect(jsonPath("$.text").value(revised.text()));
        var deleted = UUID.randomUUID();
        mvc.perform(bearer(delete(note(id)).param("baseVersion", "2").header("Idempotency-Key", deleted), owner))
                .andExpect(status().isOk()).andExpect(jsonPath("$.deleted").value(true)).andExpect(jsonPath("$.version").value(3))
                .andExpect(jsonPath("$.note").doesNotExist());
        mvc.perform(bearer(delete(note(id)).param("baseVersion", "2").header("Idempotency-Key", deleted), owner))
                .andExpect(status().isOk()).andExpect(jsonPath("$.version").value(3));
        mvc.perform(bearer(delete(note(id)).param("baseVersion", "1").header("Idempotency-Key", deleted), owner))
                .andExpect(status().isConflict());
        save(owner, id, key, body).andExpect(status().isNotFound());
        save(owner, id, UUID.randomUUID(), body).andExpect(status().isNotFound());
        mvc.perform(bearer(get(API + "/sync").param("after", "0"), owner)).andExpect(status().isOk())
                .andExpect(jsonPath("$.changes[0].version").value(3)).andExpect(jsonPath("$.changes[0].note").doesNotExist());
        assertEquals("", db.queryForObject("SELECT text FROM notes WHERE id=?", String.class, id));
        assertEquals(2, db.queryForObject("SELECT count(*) FROM backend_test_forget WHERE note_id=?", Integer.class, id));
        assertEquals(0, db.queryForObject("SELECT count(*) FROM note_requests WHERE note_id=? AND operation<>'delete' AND fingerprint IS NOT NULL", Integer.class, id));
    }

    @Test void durableClaimsTrackStatusAndIgnoreOutdatedResults() throws Exception {
        forgetTable();
        var owner = account(); var id = UUID.randomUUID();
        var original = write(0, false, "original");
        save(owner, id, UUID.randomUUID(), original).andExpect(status().isOk()).andExpect(jsonPath("$.status").value("PENDING"));
        assertEquals(1, db.queryForObject("SELECT count(*) FROM note_jobs WHERE note_id=?", Integer.class, id));
        var first = jobs.claim();
        assertNotNull(first);
        assertEquals(id, first.key().id());
        mvc.perform(bearer(get(note(id)), owner)).andExpect(jsonPath("$.status").value("PROCESSING"));
        db.update("UPDATE note_jobs SET available_at=now()-interval '1 second' WHERE note_id=?", id);
        var reclaimed = jobs.claim(); // crash/lease recovery
        assertNotNull(reclaimed);
        assertNotEquals(first.token(), reclaimed.token());
        var enrichment = new Knowledge.Enrichment("AI", "summary", List.of("ai"), "AI category", List.of());
        jobs.finish(first, enrichment, true);
        mvc.perform(bearer(get(note(id)), owner)).andExpect(jsonPath("$.status").value("PROCESSING"));
        jobs.finish(reclaimed, null, false);
        mvc.perform(bearer(get(note(id)), owner)).andExpect(jsonPath("$.status").value("FAILED"));
        var retry = bearer(post(note(id) + "/retry").param("baseVersion", "1").header("Idempotency-Key", UUID.randomUUID()), owner);
        mvc.perform(retry).andExpect(status().isOk()).andExpect(jsonPath("$.status").value("PENDING"));
        var retryClaim = jobs.claim();
        jobs.finish(retryClaim, enrichment, true);
        mvc.perform(bearer(get(note(id)), owner)).andExpect(jsonPath("$.status").value("READY"))
                .andExpect(jsonPath("$.summary").value("summary")).andExpect(jsonPath("$.version").value(1))
                .andExpect(jsonPath("$.title").value(original.title())).andExpect(jsonPath("$.tasks[0].done").value(true));
        save(owner, id, UUID.randomUUID(), write(1, false, "public edit")).andExpect(status().isOk());
        var pendingPublic = jobs.claim();
        save(owner, id, UUID.randomUUID(), write(2, true, "private now")).andExpect(status().isOk());
        jobs.finish(pendingPublic, enrichment, true);
        mvc.perform(bearer(get(note(id)), owner)).andExpect(jsonPath("$.status").value("PRIVATE"))
                .andExpect(jsonPath("$.summary").doesNotExist());
        assertEquals(0, db.queryForObject("SELECT count(*) FROM note_jobs WHERE note_id=?", Integer.class, id));
    }

    @Test void concurrentWritesPaginateWithoutLosingCommittedRowsAndChatStreams() throws Exception {
        var owner = account();
        var start = new CountDownLatch(1);
        var tasks = new ArrayList<java.util.concurrent.Future<?>>();
        try (var executor = Executors.newFixedThreadPool(8)) {
            for (int i = 0; i < NoteStore.PAGE_SIZE + 3; i++) tasks.add(executor.submit(() -> {
                start.await();
                save(owner, UUID.randomUUID(), UUID.randomUUID(), write(0, true, "parallel")).andExpect(status().isOk());
                return null;
            }));
            start.countDown();
            for (var task : tasks) task.get(20, TimeUnit.SECONDS);
        }
        var first = value(mvc.perform(bearer(get(API + "/sync").param("after", "0"), owner))
                .andExpect(status().isOk()).andExpect(jsonPath("$.hasMore").value(true)));
        assertEquals(NoteStore.PAGE_SIZE, first.path("changes").size());
        assertEquals(NoteStore.PAGE_SIZE, first.path("cursor").asInt());
        var tail = value(mvc.perform(bearer(get(API + "/sync").param("after", first.path("cursor").asText()), owner))
                .andExpect(status().isOk()).andExpect(jsonPath("$.hasMore").value(false)));
        assertEquals(3, tail.path("changes").size());
        assertEquals(NoteStore.PAGE_SIZE + 3, tail.path("cursor").asInt());
        var pending = mvc.perform(bearer(request(post(API + "/chat"), new Question(UUID.randomUUID(), "вопрос", null)), owner))
                .andExpect(org.springframework.test.web.servlet.result.MockMvcResultMatchers.request().asyncStarted()).andReturn();
        mvc.perform(asyncDispatch(pending)).andExpect(status().isOk())
                .andExpect(content().string(org.hamcrest.Matchers.allOf(
                        org.hamcrest.Matchers.containsString("event:delta\ndata:"),
                        org.hamcrest.Matchers.containsString("\"type\":\"delta\""),
                        org.hamcrest.Matchers.containsString("event:done\ndata:"))));
    }

    @Test void tasksAreIndependentIdempotentAndSurviveNoteDeletion() throws Exception {
        var owner = account(); var other = account();
        var noteId = UUID.randomUUID();
        save(owner, noteId, UUID.randomUUID(), write(0, true, "источник задачи")).andExpect(status().isOk());

        var linkedId = UUID.randomUUID(); var firstKey = UUID.randomUUID();
        var linked = new TaskWrite(0L, "Позвонить", "учебная задача", "2028-02-29", TaskPriority.HIGH, false, noteId);
        saveTask(owner, linkedId, firstKey, linked).andExpect(status().isOk())
                .andExpect(jsonPath("$.version").value(1)).andExpect(jsonPath("$.priority").value("HIGH"))
                .andExpect(jsonPath("$.noteId").value(noteId.toString()));
        saveTask(owner, linkedId, firstKey, linked).andExpect(status().isOk()).andExpect(jsonPath("$.version").value(1));
        saveTask(owner, linkedId, UUID.randomUUID(), linked).andExpect(status().isConflict());
        saveTask(owner, linkedId, firstKey, new TaskWrite(0L, "другое", null, null, TaskPriority.LOW, false, null))
                .andExpect(status().isConflict());
        mvc.perform(bearer(get(API + "/tasks"), other)).andExpect(status().isOk()).andExpect(jsonPath("$.length()").value(0));
        saveTask(other, linkedId, UUID.randomUUID(), new TaskWrite(0L, "чужая", null, null, TaskPriority.NORMAL, false, null))
                .andExpect(status().isNotFound());

        saveTask(owner, linkedId, UUID.randomUUID(), new TaskWrite(1L, "Позвонить вечером", "описание", null, TaskPriority.NORMAL, true, noteId))
                .andExpect(status().isOk()).andExpect(jsonPath("$.version").value(2))
                .andExpect(jsonPath("$.done").value(true)).andExpect(jsonPath("$.noteId").value(noteId.toString()));
        var independentId = UUID.randomUUID();
        saveTask(owner, independentId, UUID.randomUUID(), new TaskWrite(0L, "Купить чай", null, null, TaskPriority.LOW, false, null))
                .andExpect(status().isOk());
        mvc.perform(bearer(get(API + "/tasks"), owner)).andExpect(status().isOk()).andExpect(jsonPath("$.length()").value(2));

        mvc.perform(bearer(delete(note(noteId)).param("baseVersion", "1").header("Idempotency-Key", UUID.randomUUID()), owner))
                .andExpect(status().isOk());
        var afterNote = value(mvc.perform(bearer(get(API + "/tasks"), owner)).andExpect(status().isOk()));
        JsonNode linkedAfter = null;
        for (var item : afterNote) if (item.path("id").asText().equals(linkedId.toString())) linkedAfter = item;
        assertNotNull(linkedAfter);
        assertEquals(3, linkedAfter.path("version").asInt());
        assertTrue(linkedAfter.path("noteId").isMissingNode() || linkedAfter.path("noteId").isNull());
        assertEquals("Позвонить вечером", linkedAfter.path("title").asText());

        var deleteKey = UUID.randomUUID();
        mvc.perform(bearer(delete(API + "/tasks/" + linkedId).param("baseVersion", "3").header("Idempotency-Key", deleteKey), owner))
                .andExpect(status().isOk()).andExpect(jsonPath("$.status").value("DELETED"))
                .andExpect(jsonPath("$.version").value("4"));
        mvc.perform(bearer(delete(API + "/tasks/" + linkedId).param("baseVersion", "3").header("Idempotency-Key", deleteKey), owner))
                .andExpect(status().isOk()).andExpect(jsonPath("$.status").value("DELETED"));
        mvc.perform(bearer(delete(API + "/tasks/" + linkedId).param("baseVersion", "2").header("Idempotency-Key", deleteKey), owner))
                .andExpect(status().isConflict());
        mvc.perform(bearer(get(API + "/tasks"), owner)).andExpect(status().isOk()).andExpect(jsonPath("$.length()").value(1));
        saveTask(owner, linkedId, UUID.randomUUID(), new TaskWrite(4L, "не вернуть", null, null, TaskPriority.NORMAL, false, null))
                .andExpect(status().isNotFound());

        saveTask(owner, UUID.randomUUID(), UUID.randomUUID(), new TaskWrite(0L, " ", null, null, TaskPriority.NORMAL, false, null))
                .andExpect(status().isBadRequest());
        saveTask(owner, UUID.randomUUID(), UUID.randomUUID(), new TaskWrite(0L, "срок", null, "2027-02-29", TaskPriority.NORMAL, false, null))
                .andExpect(status().isBadRequest());
        saveTask(owner, UUID.randomUUID(), UUID.randomUUID(), new TaskWrite(0L, "ссылка", null, null, TaskPriority.NORMAL, false, UUID.randomUUID()))
                .andExpect(status().isBadRequest());
    }

    private void forgetTable() {
        db.execute("CREATE TABLE IF NOT EXISTS backend_test_forget(owner_id uuid NOT NULL,note_id uuid NOT NULL)");
    }

    private JsonNode account() throws Exception {
        return value(auth("register", "android", new Register(UUID.randomUUID() + "@example.invalid", "synthetic_password", INVITE))
                .andExpect(status().isOk()));
    }

    private NoteWrite write(long version, boolean isPrivate, String text) {
        return new NoteWrite(version, text, "manual", List.of("manual"), "category", true, false,
                isPrivate, List.of(new Todo(UUID.randomUUID(), "completed task", true, "2028-02-29")));
    }

    private ResultActions save(JsonNode owner, UUID id, UUID key, NoteWrite body) throws Exception {
        return mvc.perform(bearer(request(put(note(id)), body).header("Idempotency-Key", key), owner));
    }

    private ResultActions saveTask(JsonNode owner, UUID id, UUID key, TaskWrite body) throws Exception {
        return mvc.perform(bearer(request(put(API + "/tasks/" + id), body).header("Idempotency-Key", key), owner));
    }

    private ResultActions auth(String endpoint, String client, Object body) throws Exception {
        return mvc.perform(request(post(API + "/auth/" + endpoint), body).header("X-Client", client));
    }

    private MockHttpServletRequestBuilder request(MockHttpServletRequestBuilder builder, Object body) throws Exception {
        return builder.contentType(MediaType.APPLICATION_JSON).content(json.writeValueAsString(body));
    }

    private MockHttpServletRequestBuilder bearer(MockHttpServletRequestBuilder builder, JsonNode session) {
        return builder.header("Authorization", "Bearer " + session.path("accessToken").asText());
    }

    private JsonNode value(ResultActions result) throws Exception { return parse(result.andReturn().getResponse().getContentAsString()); }
    private JsonNode parse(String input) throws Exception { return json.readTree(input); }
    private static String note(UUID id) { return API + "/notes/" + id; }
}
