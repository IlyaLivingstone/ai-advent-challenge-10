package brain.server;

import brain.Agent;
import brain.BrainApplication;
import brain.Knowledge;
import brain.ai.LlmTelemetry;
import brain.ai.LlmRejection;
import brain.api.*;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.sun.net.httpserver.HttpServer;
import jakarta.servlet.http.Cookie;
import java.io.IOException;
import java.net.InetSocketAddress;
import java.math.BigDecimal;
import java.time.Clock;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneOffset;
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
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.boot.builder.SpringApplicationBuilder;
import org.springframework.context.ConfigurableApplicationContext;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.context.annotation.Primary;
import org.springframework.core.env.MapPropertySource;
import org.springframework.mock.env.MockEnvironment;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import org.springframework.core.io.ClassPathResource;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.ConnectionCallback;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.init.ScriptUtils;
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
    private static final String BOTH = "Сделай им срок 19 декабря";
    private static final String ECOWOOL = "Создай заметку о том, что можно утеплить бревенчатый дом эковатой. "
            + "Создай список задач для реализации этой идеи. Дом 9 на 9 с мансардой.";
    private static final String INVITE = "synthetic-test-invite";
    private static final String MONITOR_TOKEN = "synthetic-monitoring-token";
    private static final String RESCHEDULE = "Перенеси срок задачи «Проверить сборку» на 24 декабря 2028 года";
    private static final String SECOND = "Вторую";
    private static final String RAG_QUESTION = "Когда встреча?";
    private static final String RAG_EVIDENCE = "Встреча в пятницу.";
    private static final String SYNAPSE = "Что найдено для Synapse?";
    private static final String SYNAPSE_REJECT = "Что найдено для Synapse при ошибке генератора?";
    private static final String SYNAPSE_TERM = "synapsefixture";
    private static final String WEB = "Проверить сборку Web", ANDROID = "Проверить сборку Android";
    private static final String OPTIONS = "Какую задачу перенести: 1. Проверить сборку Android; 2. Проверить сборку Web?";
    private static volatile CountDownLatch disconnectObserved;
    private ConfigurableApplicationContext context;
    private HttpServer agentProvider;
    private PostgreSQLContainer<?> pg;
    private MockMvc mvc;
    private ObjectMapper json;
    private JdbcTemplate db;
    private JobTransactions jobs;
    private final java.util.concurrent.ConcurrentLinkedQueue<String> seenRagModels = new java.util.concurrent.ConcurrentLinkedQueue<>();

    @BeforeAll void start() throws IOException {
        String url = System.getenv("DAY33_TEST_DB_URL");
        String user = System.getenv("DAY33_TEST_DB_USERNAME");
        String password = System.getenv("DAY33_TEST_DB_PASSWORD");
        if (url == null || url.isBlank()) {
            boolean available = DockerClientFactory.instance().isDockerAvailable();
            if ("true".equalsIgnoreCase(System.getenv("DAY33_REQUIRE_POSTGRES_TESTS"))) assertTrue(available, "No disposable PostgreSQL available");
            assumeTrue(available, "Docker unavailable; configure disposable DAY33_TEST_DB_URL explicitly");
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
        agentProvider = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        var wireJson = new ObjectMapper();
        agentProvider.createContext("/chat/completions", exchange -> {
            try (exchange) {
                try {
                    var request = wireJson.readTree(exchange.getRequestBody());
                    var messages = request.path("messages");
                    var lastMessage = messages.get(messages.size() - 1);
                    var last = lastMessage.path("content").asText();
                    if (lastMessage.path("role").asText().equals("tool") && messages.valueStream()
                            .anyMatch(m -> m.path("role").asText().equals("user") && m.path("content").asText().equals(SYNAPSE_REJECT))) {
                        exchange.sendResponseHeaders(503, -1);
                        return;
                    }
                    Object completion;
                    if (last.contains(RAG_QUESTION) && last.contains(RAG_EVIDENCE)) {
                        seenRagModels.add(request.path("model").asText());
                        completion = wireJson.readTree("""
                                {"choices":[{"index":0,"message":{"role":"assistant","content":"{\\"segments\\":[{\\"source\\":1,\\"quote\\":\\"Встреча в пятницу.\\"}]}"},"finish_reason":"stop"}],
                                 "usage":{"prompt_tokens":2000,"completion_tokens":20,"prompt_cache_hit_tokens":800,"prompt_cache_miss_tokens":1200}}
                                """);
                    } else {
                        if (!request.path("stream").asBoolean()) assertEquals(100, request.path("max_tokens").asInt());
                        completion = clarificationCompletion(wireJson, request);
                    }
                    var bytes = wireJson.writeValueAsBytes(completion);
                    exchange.getResponseHeaders().set("Content-Type", "application/json");
                    exchange.sendResponseHeaders(200, bytes.length);
                    exchange.getResponseBody().write(bytes);
                } catch (AssertionError | RuntimeException invalid) {
                    exchange.sendResponseHeaders(400, -1);
                }
            }
        });
        agentProvider.start();
        var props = new java.util.HashMap<String, Object>(Map.of("spring.datasource.url", url, "spring.datasource.username", user,
                "spring.datasource.password", password == null ? "" : password,
                "brain.invite", INVITE, "brain.version", "backend-it", "brain.worker.enabled", "false", "server.port", "0",
                "DEEPSEEK_API_KEY", "synthetic-model-key", "BRAIN_DEEPSEEK_BASE_URL", "http://127.0.0.1:" + agentProvider.getAddress().getPort(),
                "BRAIN_MODEL_DIR", ""));
        props.put("BRAIN_MONITOR_TOKEN", MONITOR_TOKEN);
        props.put("BRAIN_MONITOR_RETENTION_DAYS", "30");
        props.put("BRAIN_DEEPSEEK_MODEL", "deepseek-chat");
        props.put("BRAIN_LLM_TARIFF_VERSION", "synthetic-it-v1");
        props.put("BRAIN_LLM_INPUT_HIT_USD_PER_MTOK", "0.10");
        props.put("BRAIN_LLM_INPUT_MISS_USD_PER_MTOK", "0.30");
        props.put("BRAIN_LLM_OUTPUT_USD_PER_MTOK", "1.20");
        props.put("BRAIN_DEEPSEEK_SIMPLE_MODEL", "deepseek-flash");
        props.put("BRAIN_LLM_SIMPLE_TARIFF_VERSION", "synthetic-simple-v1");
        props.put("BRAIN_LLM_SIMPLE_INPUT_HIT_USD_PER_MTOK", "0.25");
        props.put("BRAIN_LLM_SIMPLE_INPUT_MISS_USD_PER_MTOK", "1");
        props.put("BRAIN_LLM_SIMPLE_OUTPUT_USD_PER_MTOK", "2");
        props.put("BRAIN_LLM_USER_MAX_REQUESTS", "50"); // legacy multi-step HTTP fixtures; focused test below uses 3
        props.put("BRAIN_LLM_DAILY_BUDGET_USD", "10"); // persistent test DB may be reused across runs; budget tests use an isolated clock/cap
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
        if (agentProvider != null) agentProvider.stop(0);
        if (pg != null) pg.stop();
    }

    @Test void simultaneousBudgetReservationsAreAtomicAcrossInstances() throws Exception {
        var ledger = context.getBean(LlmLedger.class);
        var day = differentTestDay();
        try (var pool = Executors.newVirtualThreadPerTaskExecutor()) {
            var start = new CountDownLatch(1);
            var requests = new ArrayList<java.util.concurrent.Future<Boolean>>();
            for (int i = 0; i < 10; i++) requests.add(pool.submit(() -> {
                assertTrue(start.await(3, TimeUnit.SECONDS));
                return ledger.reserve(day, new BigDecimal("0.001"), new BigDecimal("0.003"));
            }));
            start.countDown();
            int admitted = 0;
            for (var request : requests) if (request.get(5, TimeUnit.SECONDS)) admitted++;
            assertEquals(3, admitted);
            assertEquals(0, new BigDecimal("0.003").compareTo(ledger.charged(day)));
        }
    }

    @Test void unknownAndAbandonedReservationsSurviveGuardRestartAndRollOverUtc() throws Exception {
        var ledger = context.getBean(LlmLedger.class);
        var day = differentTestDay();
        var first = day.atTime(23, 59, 59).toInstant(ZoneOffset.UTC);
        var policy = guardSettings().withProperty("BRAIN_LLM_DAILY_BUDGET_USD", "0.0025");
        var original = new LlmGuard(ledger, new SimpleMeterRegistry(), policy, Clock.fixed(first, ZoneOffset.UTC));
        var unknown = new LlmTelemetry.Usage(null, null, null, null);
        var deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(10);
        original.acquire("deepseek-chat", 100, 100, deadline, () -> false).settle(true, unknown);
        // Simulate process loss after SQL commit and before settlement of the next reserve.
        var abandoned = original.acquire("deepseek-chat", 0, 0, deadline, () -> false);

        var restarted = new LlmGuard(ledger, new SimpleMeterRegistry(), policy, Clock.fixed(first, ZoneOffset.UTC));
        assertEquals(LlmRejection.Reason.llm_budget_exhausted, assertThrows(LlmRejection.class,
                () -> restarted.acquire("deepseek-chat", 100, 100, deadline, () -> false)).reason());
        assertEquals(0, new BigDecimal("0.002236").compareTo(ledger.charged(day)));

        var tomorrow = first.plusSeconds(1);
        var rolled = new LlmGuard(ledger, new SimpleMeterRegistry(), policy, Clock.fixed(tomorrow, ZoneOffset.UTC));
        rolled.acquire("deepseek-chat", 100, 100, deadline, () -> false)
                .settle(true, new LlmTelemetry.Usage(10L, 3L, 0L, 10L));
        assertEquals(0, new BigDecimal("0.000042").compareTo(ledger.charged(day.plusDays(1))));
        abandoned.settle(false, unknown); // a late pre-egress cancellation only adjusts the old day
        assertEquals(0, new BigDecimal("0.000042").compareTo(ledger.charged(day.plusDays(1))));
    }

    @Test void logicalRateIsThreePlusOneAcrossOperationsAndDoesNotAffectLibrary() throws Exception {
        var owner = account();
        var id = UUID.fromString(owner.path("userId").asText());
        var other = UUID.fromString(account().path("userId").asText());
        var ledger = context.getBean(LlmLedger.class);
        var instant = Instant.now();
        var guard = new LlmGuard(ledger, new SimpleMeterRegistry(), guardSettings(), Clock.fixed(instant, ZoneOffset.UTC));
        for (int i = 0; i < 3; i++) guard.admitUser(id);
        var restarted = new LlmGuard(ledger, new SimpleMeterRegistry(), guardSettings(), Clock.fixed(instant, ZoneOffset.UTC));
        var denied = assertThrows(LlmRejection.class, () -> restarted.admitUser(id));
        assertEquals(LlmRejection.Reason.llm_rate_limited, denied.reason());
        assertEquals(60, denied.retryAfterSeconds());
        restarted.admitUser(other);
        var next = new LlmGuard(ledger, new SimpleMeterRegistry(), guardSettings(), Clock.fixed(instant.plusSeconds(60), ZoneOffset.UTC));
        next.admitUser(id);

        db.update("UPDATE llm_user_window SET requests=50 WHERE owner_id=?", id);
        var payload = new ConversationRequest(UUID.randomUUID(), "Синтетический запрос", null, null, true);
        mvc.perform(bearer(request(post(API + "/conversations/stream"), payload), owner).accept(MediaType.TEXT_EVENT_STREAM))
                .andExpect(status().isTooManyRequests()).andExpect(header().exists("Retry-After"))
                .andExpect(jsonPath("$.code").value("llm_rate_limited"));
        mvc.perform(bearer(get(API + "/tasks"), owner)).andExpect(status().isOk());
    }

    @Test void llmRejectionAfterSseStartIsOneTerminalErrorWithoutPersistingDraft() throws Exception {
        var owner = account();
        var thread = UUID.randomUUID();
        var events = conversation(owner, thread, false, Map.of("limitError", true, "calls", List.of(
                call("create_task", Map.of("title", "Синтетический черновик")))));
        var end = events.getLast();
        assertEquals("error", end.path("type").asText());
        assertEquals("llm_budget_exhausted", end.path("code").asText());
        assertEquals(120, end.path("retryAfterSeconds").asInt());
        assertEquals(1, events.stream().filter(e -> e.path("type").asText().matches("error|done")).count());
        assertTrue(history(owner, thread).isEmpty());
        assertEquals(0, agentRows(owner));
        mvc.perform(bearer(get(API + "/tasks"), owner)).andExpect(jsonPath("$").isEmpty());
    }

    @Test void realRagUsesSimpleTariffThenCacheWithSeparateHistoryAndMetrics() throws Exception {
        var owner = account();
        var id = UUID.fromString(owner.path("userId").asText());
        var note = UUID.randomUUID();
        db.update("""
                INSERT INTO notes(owner_id,id,version,cursor,text,title,status,created_at,updated_at,private_note,archived,favorite,deleted)
                VALUES(?,?,1,1,?,?,'READY',now(),now(),false,false,false,false)
                """, id, note, RAG_EVIDENCE, "Встреча");
        db.update("INSERT INTO brain_chunks(owner_id,note_id,version,ordinal,passage) VALUES(?,?,1,0,?)", id, note, RAG_EVIDENCE);
        var day = LocalDate.now(ZoneOffset.UTC);
        var ledger = context.getBean(LlmLedger.class);
        var ledgerBefore = ledger.charged(day);
        var meters = context.getBean(io.micrometer.core.instrument.MeterRegistry.class);
        double logicalBefore = meters.counter("second_brain_llm_logical_requests", "operation", "rag_answer").count();
        double hitsBefore = meters.counter("second_brain_llm_cache_requests", "operation", "rag_answer", "result", "hit").count();
        double missesBefore = meters.counter("second_brain_llm_cache_requests", "operation", "rag_answer", "result", "miss").count();
        var start = Instant.now().atOffset(ZoneOffset.UTC);
        var threads = List.of(UUID.randomUUID(), UUID.randomUUID());
        for (var thread : threads) {
            var pending = mvc.perform(bearer(request(post(API + "/chat"), new Question(thread, RAG_QUESTION, null)), owner)
                            .header("X-Synapse-Trace", "1"))
                    .andExpect(org.springframework.test.web.servlet.result.MockMvcResultMatchers.request().asyncStarted()).andReturn();
            var response = mvc.perform(asyncDispatch(pending)).andExpect(status().isOk()).andReturn().getResponse();
            String sse = response.getContentAsString(java.nio.charset.StandardCharsets.UTF_8);
            assertTrue(sse.contains(RAG_EVIDENCE) && sse.contains("event:done") && !sse.contains("event:error")
                    && !sse.contains("event:rag") && !sse.contains("\"chunk\":"), sse);
            assertEquals(1, db.queryForObject("SELECT count(*) FROM brain_turns WHERE owner_id=? AND thread_id=? AND answer=?",
                    Integer.class, id, thread, RAG_EVIDENCE));
        }
        assertEquals(List.of("deepseek-flash"), List.copyOf(seenRagModels));
        awaitMonitoringCount("SELECT count(*) FROM llm_attempt WHERE started_at >= ? AND model='deepseek-flash'", 1, start);
        var recorded = db.queryForMap("SELECT cost_usd,tariff_version FROM llm_attempt WHERE started_at >= ? AND model='deepseek-flash'", start);
        var expected = new BigDecimal("0.00144");
        assertEquals("synthetic-simple-v1", recorded.get("tariff_version"));
        assertEquals(0, expected.compareTo((BigDecimal) recorded.get("cost_usd")));
        assertEquals(0, expected.compareTo(ledger.charged(day).subtract(ledgerBefore)));
        assertEquals(logicalBefore + 2, meters.counter("second_brain_llm_logical_requests", "operation", "rag_answer").count());
        assertEquals(hitsBefore + 1, meters.counter("second_brain_llm_cache_requests", "operation", "rag_answer", "result", "hit").count());
        assertEquals(missesBefore + 1, meters.counter("second_brain_llm_cache_requests", "operation", "rag_answer", "result", "miss").count());
    }

    private static LocalDate differentTestDay() {
        return LocalDate.of(2080, 1, 1).plusDays(Math.floorMod(UUID.randomUUID().getLeastSignificantBits(), 1_000_000L));
    }

    private static MockEnvironment guardSettings() {
        return new MockEnvironment().withProperty("BRAIN_LLM_TARIFF_VERSION", "synthetic-test")
                .withProperty("BRAIN_LLM_INPUT_HIT_USD_PER_MTOK", "1")
                .withProperty("BRAIN_LLM_INPUT_MISS_USD_PER_MTOK", "3")
                .withProperty("BRAIN_LLM_OUTPUT_USD_PER_MTOK", "4");
    }

    @Test void hybridSearchRequiresOwnerAndEnforcesLibraryFiltersWithoutModel() throws Exception {
        var owner = account();
        var id = UUID.randomUUID();
        saveTask(owner, id, UUID.randomUUID(), new TaskWrite(0L, "Полину в садик", null, "2026-04-03",
                TaskPriority.NORMAL, false, null)).andExpect(status().isOk());
        var path = API + "/search/hybrid";
        var body = Map.of("query", "Полина", "scope", "tasks", "filter", "late", "today", "2026-04-04");
        mvc.perform(request(post(path), body)).andExpect(status().isUnauthorized());
        mvc.perform(bearer(request(post(path), body), owner)).andExpect(status().isOk())
                .andExpect(header().string("Cache-Control", "no-store"))
                .andExpect(jsonPath("$[0].id").value(id.toString())).andExpect(jsonPath("$[0].lexical").value(true))
                .andExpect(jsonPath("$[0].semantic").value(0.0)).andExpect(jsonPath("$[0].title").doesNotExist());
        mvc.perform(bearer(request(post(path), body), account())).andExpect(status().isOk()).andExpect(jsonPath("$").isEmpty());
        mvc.perform(bearer(request(post(path), Map.of("scope", "notes", "filter", "private", "today", "2026-04-04",
                "query", "Полина")), owner)).andExpect(status().isBadRequest());
    }

    @Test void balanceRequiresMonitorTokenAndNeverCallsACompatibleProvider() throws Exception {
        var request = get(MonitoringController.BASE + "/balance")
                .param("from", "2026-01-01T00:00:00Z").param("to", "2026-01-02T00:00:00Z");
        mvc.perform(request).andExpect(status().isUnauthorized()).andExpect(header().string("Cache-Control", "no-store"));
        mvc.perform(monitor(request)).andExpect(status().isServiceUnavailable())
                .andExpect(jsonPath("$.code").value("unavailable"));
        mvc.perform(monitor(get(MonitoringController.BASE + "/balance").param("from", "bad").param("to", "bad")))
                .andExpect(status().isBadRequest());
    }

    @Test void accountBalanceCachesSnapshotsAndOnlyComputesChangesAcrossDistinctNearBoundaries() {
        var at = Instant.now().truncatedTo(java.time.temporal.ChronoUnit.SECONDS);
        var calls = new java.util.concurrent.atomic.AtomicInteger();
        var provider = new DeepSeekBalance("https://api.deepseek.com", "synthetic-" + UUID.randomUUID()) {
            @Override Map<String, java.math.BigDecimal> fetch() {
                return Map.of("USD", new java.math.BigDecimal(calls.incrementAndGet() == 1 ? "3.201" : "2.100001"),
                        "CNY", new java.math.BigDecimal("0.00"));
            }
        };
        var first = new BalanceController(db, provider, 30, java.time.Clock.fixed(at, ZoneOffset.UTC));
        var from = at.minusSeconds(30).toString();
        var to = at.plusSeconds(3600).toString();
        var firstRow = json.valueToTree(first.balance(from, at.toString())).at("/balances/0");
        assertTrue(firstRow.path("delta").isNull()); // both boundaries resolve to one snapshot
        var second = new BalanceController(db, provider, 30, java.time.Clock.fixed(at.plusSeconds(3500), ZoneOffset.UTC));
        var result = json.valueToTree(second.balance(from, to));
        assertEquals("-1.100999", result.at("/balances/0/delta").asText());
        assertEquals("2.100001", result.at("/balances/0/total_balance").asText());
        assertEquals(at.toString(), result.at("/balances/0/from_at").asText());
        assertEquals(at.plusSeconds(3500).toString(), result.at("/balances/0/to_at").asText());
        assertEquals("0.00", result.at("/balances/1/delta").asText());
        var restarted = new BalanceController(db, provider, 30, java.time.Clock.fixed(at.plusSeconds(3600), ZoneOffset.UTC));
        var missing = json.valueToTree(restarted.balance(at.minusSeconds(601).toString(), to));
        assertTrue(missing.at("/balances/0/from_at").isNull());
        assertTrue(missing.at("/balances/0/delta").isNull());
        assertEquals(2, calls.get());
    }

    @Test void monitoringIsReadOnlyAndSummarizesOnlyKnownValues() throws Exception {
        var start = Instant.parse("2071-01-03T00:00:00Z").plusSeconds(new java.util.Random().nextLong(100_000_000));
        var summary = get(MonitoringController.BASE + "/summary")
                .param("from", start.toString()).param("to", start.plusSeconds(5).toString());
        mvc.perform(summary).andExpect(status().isUnauthorized()).andExpect(header().string("Cache-Control", "no-store"));
        mvc.perform(bearer(summary, account())).andExpect(status().isUnauthorized());
        mvc.perform(post(MonitoringController.BASE + "/summary").header("Authorization", "Bearer " + MONITOR_TOKEN))
                .andExpect(status().isMethodNotAllowed());
        mvc.perform(monitor(get(MonitoringController.BASE + "/summary").param("from", "2071-01-03T00:00:00")
                .param("to", start.plusSeconds(5).toString()))).andExpect(status().isBadRequest());

        var recorder = context.getBean(MonitoringRecorder.class);
        var turn = UUID.randomUUID();
        var call = UUID.randomUUID();
        var request = UUID.randomUUID();
        recorder.attempt(new LlmTelemetry.Attempt(request, call, turn, 0, start, start.plusMillis(100), 100,
                "deepseek-chat", "agent_chat", LlmTelemetry.Status.success, 200, null, new LlmTelemetry.Usage(10L, 3L, 4L, 6L)));
        recorder.tool(new LlmTelemetry.ToolExecution(request, turn, start.plusMillis(110), LlmTelemetry.Tool.list_tasks,
                LlmTelemetry.Status.success));
        recorder.attempt(new LlmTelemetry.Attempt(UUID.randomUUID(), call, turn, 1, start.plusSeconds(1), start.plusMillis(1200), 200,
                "deepseek-chat", "agent_chat", LlmTelemetry.Status.error, 429, LlmTelemetry.Error.http_429,
                new LlmTelemetry.Usage(null, null, null, null)));
        recorder.attempt(new LlmTelemetry.Attempt(UUID.randomUUID(), UUID.randomUUID(), null, 0, start.plusSeconds(2), start.plusSeconds(4), 2000,
                "custom-compatible", "rag_answer", LlmTelemetry.Status.cancelled, null, null, new LlmTelemetry.Usage(null, null, null, null)));
        awaitMonitoringCount("SELECT count(*) FROM llm_attempt WHERE started_at BETWEEN ? AND ?", 3,
                start.atOffset(ZoneOffset.UTC), start.plusSeconds(5).atOffset(ZoneOffset.UTC));

        var data = value(mvc.perform(monitor(get(MonitoringController.BASE + "/summary")
                .param("from", start.toString()).param("to", start.plusSeconds(5).toString()))).andExpect(status().isOk()));
        assertEquals(3, data.path("attempts").asInt());
        assertEquals(1, data.path("turns").asInt());
        assertEquals(1, data.path("successes").asInt());
        assertEquals(1, data.path("errors").asInt());
        assertEquals(1, data.path("retries").asInt());
        assertEquals(1, data.path("cancelled").asInt());
        assertEquals(1, data.path("usage_known_attempts").asInt());
        assertEquals(1, data.path("cost_known_attempts").asInt());
        assertEquals(10, data.path("input_tokens").asInt());
        assertEquals(0.0000058, data.path("cost_usd").asDouble(), 0.000000000001);
        assertEquals(195.0, data.at("/duration_ms/p95").asDouble());
        assertEquals(1, data.at("/errors_by_type/http_429").asInt());
        assertTrue(data.path("latest_invalid_response").isNull());
        assertEquals(1, data.at("/tools/list_tasks/success").asInt());
        assertTrue(data.at("/cost_by_model/custom-compatible/cost_usd").isNull()
                || data.at("/cost_by_model/custom-compatible/cost_usd").isMissingNode());
        assertEquals("synthetic-it-v1", db.queryForObject("SELECT tariff_version FROM llm_attempt WHERE request_id=?", String.class, request));

        var top = value(mvc.perform(monitor(get(MonitoringController.BASE + "/top").param("by", "cost")
                .param("from", start.toString()).param("to", start.plusSeconds(2).toString()))).andExpect(status().isOk())).path("items");
        assertEquals(1, top.size());
        assertEquals(request.toString(), top.get(0).path("request_id").asText());
        var totals = value(mvc.perform(monitor(get(MonitoringController.BASE + "/top").param("by", "duration").param("group", "turn")
                .param("from", start.toString()).param("to", start.plusSeconds(5).toString()))).andExpect(status().isOk())).path("items");
        assertEquals(2, totals.get(0).path("attempts").asInt());
        assertEquals(300, totals.get(0).path("duration_ms").asInt());

        var empty = value(mvc.perform(monitor(get(MonitoringController.BASE + "/summary")
                .param("from", start.plusSeconds(5).toString()).param("to", start.plusSeconds(6).toString()))).andExpect(status().isOk()));
        assertEquals(0, empty.path("attempts").asInt(-1));
        assertEquals(0, empty.path("cost_known_attempts").asInt(-1));
        assertFalse(empty.path("cost_usd").isNumber());
        assertFalse(empty.at("/duration_ms/p95").isNumber());

        String scrape = mvc.perform(get("/actuator/prometheus")).andExpect(status().isOk()).andReturn().getResponse().getContentAsString();
        assertTrue(scrape.contains("second_brain_llm_attempts_total{"));
        assertTrue(scrape.contains("second_brain_llm_duration_seconds_bucket{"));
        assertTrue(scrape.contains("le=\"+Inf\""));
        assertTrue(scrape.contains("le=\"25.0\""));
        assertTrue(scrape.contains("second_brain_llm_cost_usd_total{"));
        assertTrue(scrape.contains("second_brain_llm_cost_known_total{"));
        assertTrue(scrape.contains("second_brain_llm_retries_total{"));
        assertTrue(scrape.contains("second_brain_agent_tool_executions_total{"));
        assertTrue(scrape.contains("model=\"other\""));
        assertFalse(scrape.contains("custom-compatible"));
        assertFalse(scrape.contains(request.toString()));
        assertFalse(scrape.contains(turn.toString()));

        var prior = Instant.now().minus(java.time.Duration.ofDays(31));
        var old = UUID.randomUUID();
        recorder.attempt(new LlmTelemetry.Attempt(old, UUID.randomUUID(), turn, 0, prior, prior.plusMillis(100), 100,
                "deepseek-chat", "agent_chat", LlmTelemetry.Status.success, 200, null, new LlmTelemetry.Usage(null, null, null, null)));
        recorder.tool(new LlmTelemetry.ToolExecution(old, turn, prior.plusMillis(110), LlmTelemetry.Tool.list_tasks,
                LlmTelemetry.Status.success));
        awaitMonitoringCount("SELECT count(*) FROM llm_tool_execution WHERE request_id=?", 1, old);
        recorder.expire();
        awaitMonitoringCount("SELECT count(*) FROM llm_attempt WHERE request_id=?", 0, old);
        assertEquals(0L, db.queryForObject("SELECT count(*) FROM llm_tool_execution WHERE request_id=?", Long.class, old));
    }

    @Test void latestInvalidResponseLinksOnlyTheSameTurnAndCall() throws Exception {
        var start = Instant.parse("2081-01-03T00:00:00Z").plusSeconds(new java.util.Random().nextLong(100_000_000));
        var recorder = context.getBean(MonitoringRecorder.class);
        var turn = UUID.randomUUID();
        var call = UUID.randomUUID();
        var request = UUID.randomUUID();
        var failed = UUID.randomUUID();
        var usage = new LlmTelemetry.Usage(null, null, null, null);
        // Legacy positional insert: the 18 V6 values must still work without an error_detail.
        db.update("""
                INSERT INTO llm_attempt VALUES (?, ?, NULL, 0, ?, ?, 100, 'deepseek-chat', 'rag_answer',
                    'error', 200, 'invalid_response', NULL, NULL, NULL, NULL, NULL, NULL)
                """, UUID.randomUUID(), UUID.randomUUID(), start.atOffset(ZoneOffset.UTC), start.plusMillis(100).atOffset(ZoneOffset.UTC));
        recorder.attempt(new LlmTelemetry.Attempt(request, UUID.randomUUID(), turn, 0, start.plusMillis(200), start.plusMillis(300),
                100, "deepseek-chat", "agent_chat", LlmTelemetry.Status.success, 200, null, usage));
        recorder.tool(new LlmTelemetry.ToolExecution(request, turn, start.plusMillis(400), LlmTelemetry.Tool.list_tasks,
                LlmTelemetry.Status.success));
        recorder.tool(new LlmTelemetry.ToolExecution(request, turn, start.plusMillis(500), LlmTelemetry.Tool.count_tasks,
                LlmTelemetry.Status.error));
        var other = UUID.randomUUID();
        var otherTurn = UUID.randomUUID();
        recorder.attempt(new LlmTelemetry.Attempt(other, UUID.randomUUID(), otherTurn, 0, start.plusMillis(600),
                start.plusMillis(700), 100, "deepseek-chat", "agent_chat", LlmTelemetry.Status.success, 200, null, usage));
        recorder.tool(new LlmTelemetry.ToolExecution(other, otherTurn, start.plusMillis(800), LlmTelemetry.Tool.search_notes,
                LlmTelemetry.Status.success));
        var at = start.plusSeconds(1);
        recorder.attempt(new LlmTelemetry.Attempt(failed, call, turn, 0, at, at.plusMillis(123), 123, "deepseek-chat",
                "agent_chat", LlmTelemetry.Status.error, 200, LlmTelemetry.Error.invalid_response, usage, "incomplete_stream"));
        recorder.attempt(new LlmTelemetry.Attempt(UUID.randomUUID(), call, turn, 1, start.plusSeconds(2), start.plusMillis(2100),
                100, "deepseek-chat", "agent_chat", LlmTelemetry.Status.success, 200, null, usage));
        awaitMonitoringCount("SELECT count(*) FROM llm_attempt WHERE call_id=?", 2, call);

        var legacy = latestInvalid(start, at);
        assertEquals(start.toString(), legacy.path("started_at").asText());
        for (String field : List.of("detail", "previous_tool", "retry_status", "size_limit_kind", "observed_size", "size_limit"))
            assertTrue(legacy.path(field).isNull(), field);
        var latest = latestInvalid(start, start.plusSeconds(3));
        assertEquals(latest, latestInvalid(at, start.plusSeconds(2)));
        assertEquals(12, latest.size());
        assertEquals(at.toString(), latest.path("started_at").asText());
        assertEquals("deepseek-chat", latest.path("model").asText());
        assertEquals("agent_chat", latest.path("operation").asText());
        assertEquals(123, latest.path("duration_ms").asInt());
        assertEquals(200, latest.path("http_status").asInt());
        assertEquals("incomplete_stream", latest.path("detail").asText());
        assertEquals("list_tasks", latest.path("previous_tool").asText());
        assertEquals(0, latest.path("retry_count").asInt(-1));
        assertEquals("success", latest.path("retry_status").asText());
        assertThrows(org.springframework.dao.DataIntegrityViolationException.class,
                () -> db.update("UPDATE llm_attempt SET error_detail='arbitrary text' WHERE request_id=?", failed));
        assertThrows(org.springframework.dao.DataIntegrityViolationException.class,
                () -> db.update("UPDATE llm_attempt SET error_detail='invalid_json' WHERE request_id=?", request));
        assertThrows(org.springframework.dao.DataIntegrityViolationException.class,
                () -> db.update("UPDATE llm_attempt SET size_limit_kind='body_chars', observed_size=2, size_limit=1 WHERE request_id=?", failed));
    }

    @Test void responseSizeMeasurementsAreBoundedToOversizeAttemptsAndOptionalForV7() throws Exception {
        var start = Instant.parse("2086-01-03T00:00:00Z").plusSeconds(new java.util.Random().nextLong(100_000_000));
        var at = start.plusSeconds(1);
        var request = UUID.randomUUID();
        // A V7 writer can still report response_too_large without measurements after a rollback.
        db.update("""
                INSERT INTO llm_attempt VALUES (?, ?, NULL, 0, ?, ?, 100, 'deepseek-chat', 'agent_chat',
                    'error', 200, 'invalid_response', NULL, NULL, NULL, NULL, NULL, NULL, 'response_too_large')
                """, UUID.randomUUID(), UUID.randomUUID(), start.atOffset(ZoneOffset.UTC), start.plusMillis(100).atOffset(ZoneOffset.UTC));
        context.getBean(MonitoringRecorder.class).attempt(new LlmTelemetry.Attempt(request, UUID.randomUUID(),
                UUID.randomUUID(), 0, at, at.plusMillis(100), 100, "deepseek-chat", "agent_chat", LlmTelemetry.Status.error,
                200, LlmTelemetry.Error.invalid_response, new LlmTelemetry.Usage(null, null, null, null),
                "response_too_large", "stream_bytes", 2097153L, 2097152L));
        awaitMonitoringCount("SELECT count(*) FROM llm_attempt WHERE request_id=?", 1, request);
        var legacy = latestInvalid(start, at);
        assertEquals("response_too_large", legacy.path("detail").asText());
        for (String field : List.of("size_limit_kind", "observed_size", "size_limit")) assertTrue(legacy.path(field).isNull(), field);
        var latest = latestInvalid(start, at.plusSeconds(1));
        assertEquals("stream_bytes", latest.path("size_limit_kind").asText());
        assertEquals(2097153L, latest.path("observed_size").longValue());
        assertEquals(2097152L, latest.path("size_limit").longValue());
        for (String assignment : List.of("size_limit_kind='arbitrary text'", "size_limit_kind=NULL", "observed_size=NULL",
                "size_limit=NULL", "size_limit=0", "observed_size=size_limit", "error_detail=NULL")) {
            assertThrows(org.springframework.dao.DataIntegrityViolationException.class,
                    () -> db.update("UPDATE llm_attempt SET " + assignment + " WHERE request_id=?", request), assignment);
        }
    }

    private JsonNode latestInvalid(Instant from, Instant to) throws Exception {
        return value(mvc.perform(monitor(get(MonitoringController.BASE + "/summary")
                .param("from", from.toString()).param("to", to.toString()))).andExpect(status().isOk()))
                .path("latest_invalid_response");
    }

    private MockHttpServletRequestBuilder monitor(MockHttpServletRequestBuilder request) {
        return request.header("Authorization", "Bearer " + MONITOR_TOKEN);
    }

    private void awaitMonitoringCount(String sql, long target, Object... parameters) throws InterruptedException {
        for (int i = 0; i < 80; i++) {
            if (db.queryForObject(sql, Long.class, parameters) == target) return;
            Thread.sleep(25);
        }
        fail("Monitoring event count did not reach " + target);
    }

    @Configuration(proxyBeanMethods = false)
    static class TestConfig {
        @Primary @Bean Knowledge testKnowledge(JdbcTemplate db, @Qualifier("knowledge") Knowledge realKnowledge) {
            return new Knowledge() {
                @Override public Enrichment process(UUID owner, Note note) { throw new UnsupportedOperationException(); }
                @Override public void forget(UUID owner, UUID id) {
                    db.update("INSERT INTO backend_test_forget(owner_id,note_id) VALUES(?,?)", owner, id);
                }
                @Override public List<Hit> search(UUID owner, Search req) {
                    if (SYNAPSE_TERM.equals(req.query())) return realKnowledge.search(owner, req);
                    if (!req.query().startsWith("agent-rag:")) return List.of();
                    return java.util.Arrays.stream(req.query().substring("agent-rag:".length()).split(","))
                            .map(UUID::fromString).map(id -> new Hit(id, "непроверенный заголовок", "дословный фрагмент", 1.0))
                            .toList();
                }
                @Override public List<SearchEvidence> searchEvidence(UUID owner, Search req) {
                    return SYNAPSE_TERM.equals(req.query()) ? realKnowledge.searchEvidence(owner, req)
                            : Knowledge.super.searchEvidence(owner, req);
                }
                @Override public List<Hit> related(UUID owner, UUID id) { return List.of(); }
                @Override public List<ChatMessage> history(UUID owner, UUID threadId) { return List.of(); }
                @Override public void chat(UUID owner, Question req, java.util.function.Consumer<StreamEvent> emit,
                        java.util.function.BooleanSupplier cancelled) {
                    if (RAG_QUESTION.equals(req.question())) {
                        realKnowledge.chat(owner, req, emit, cancelled);
                        return;
                    }
                    emit.accept(new StreamEvent(EventType.delta, "ответ", null, null));
                }
            };
        }

        @Primary @Bean Agent testAgent(ObjectMapper json, @Qualifier("agent") Agent realAgent) {
            return (history, question, today, tools) -> {
                if (RESCHEDULE.equals(question) || SECOND.equals(question) || BOTH.equals(question)
                        || SYNAPSE.equals(question) || SYNAPSE_REJECT.equals(question)
                        || ECOWOOL.equals(question) || "\"oversized\"".equals(question) || "\"truncated\"".equals(question)
                        || "\"emptyReply\"".equals(question))
                    return realAgent.run(history, question, today, tools);
                try {
                    var script = json.readTree(question);
                    if (script.has("historySize")) assertEquals(script.path("historySize").asInt(), history.size());
                    if (script.has("readOnly")) assertEquals(script.path("readOnly").asBoolean(), tools.readOnly());
                    if (script.has("previousStatus")) {
                        assertEquals(script.path("previousStatus").asText(), json.readTree(history.getLast().content()).path("status").asText());
                    }
                    if (script.has("todayZone")) {
                        assertEquals(java.time.LocalDate.now(java.time.ZoneId.of(script.path("todayZone").asText())), today);
                    }
                    if (script.has("candidate")) {
                        var previous = json.readTree(history.getLast().content());
                        assertEquals("CLARIFY", previous.path("status").asText());
                        assertTrue(previous.path("candidates").toString().contains(script.path("candidate").asText()));
                    }
                    String last = "Ответ агента";
                    for (var call : script.path("calls")) last = tools.call(call.path("tool").asText(), call.path("args").asText());
                    if (script.path("disconnect").asBoolean()) {
                        // Open a real stream with a pending in-memory draft, then await transport cancellation.
                        try {
                            for (int i = 0; i < 80 && !tools.cancelled(); i++) Thread.sleep(100);
                        } catch (InterruptedException stopped) { Thread.currentThread().interrupt(); }
                        if (tools.cancelled()) disconnectObserved.countDown();
                    }
                    if (script.has("delta")) tools.delta(script.path("delta").asText());
                    if (script.path("limitError").asBoolean()) throw new LlmRejection(LlmRejection.Reason.llm_budget_exhausted, 120);
                    if (script.path("throwAfter").asBoolean()) throw new IllegalStateException("synthetic private diagnostic");
                    return new Agent.Result(AgentStatus.valueOf(script.path("status").asText("ANSWER")), last);
                } catch (com.fasterxml.jackson.core.JsonProcessingException e) {
                    throw new AssertionError(e);
                }
            };
        }
    }

    private static Object clarificationCompletion(ObjectMapper json, JsonNode request) throws IOException {
        var messages = request.path("messages");
        var last = messages.get(messages.size() - 1);
        var content = last.path("content").asText();
        if (SYNAPSE.equals(content) || SYNAPSE_REJECT.equals(content)) {
            return invocation(json, "search_notes", Map.of("query", SYNAPSE_TERM));
        }
        if (last.path("role").asText().equals("tool")) {
            var result = json.readTree(content);
            assertTrue(result.path("ok").asBoolean());
            if (result.has("notes")) return completion(json, Map.of("status", "ANSWER", "text", "Синтетический ответ."));
            if (result.path("pending").asBoolean()) return completion(json, Map.of("status", "PROPOSAL", "text", "Проверьте срок"));
            var tasks = result.path("tasks");
            if (messages.size() > 5) {
                assertEquals(1, tasks.size());
                assertEquals(WEB, tasks.get(0).path("title").asText());
                return invocation(json, "update_task", Map.of("taskId", UUID.fromString(tasks.get(0).path("id").asText()),
                        "dueDate", "2028-12-24"));
            }
            assertEquals(2, tasks.size());
            assertEquals(WEB, tasks.get(0).path("title").asText());
            assertEquals(ANDROID, tasks.get(1).path("title").asText());
            // Deliberately show options in reverse tool order; "Вторую" means the second displayed option.
            return completion(json, Map.of("status", "CLARIFY", "text", OPTIONS));
        }
        if ("\"oversized\"".equals(content)) return completion(json, Map.of("status", "ANSWER", "text", "private".repeat(8000)));
        if ("\"truncated\"".equals(content)) return wireReply("length", Map.of("content", "private partial"));
        if ("\"emptyReply\"".equals(content)) return wireReply("stop", Map.of("content", "\n   \n  "));
        if (RESCHEDULE.equals(content)) return invocation(json, "list_tasks", Map.of("query", "Проверить сборку"));
        if (ECOWOOL.equals(content)) return invocation(json, "create_note", Map.of("title", "Утепление эковатой",
                "text", "Бревенчатый дом 9 на 9 с мансардой", "tasks", List.of(Map.of("title", "Замеры"),
                        Map.of("title", "Смета"), Map.of("title", "Подрядчики"))));
        if (BOTH.equals(content)) {
            var candidates = json.readTree(messages.get(2).path("content").asText()).path("candidates");
            assertEquals(2, candidates.size());
            return invocation(json, "batch_tasks", Map.of("action", "update_task", "items", List.of(
                    Map.of("taskId", candidates.get(0).path("id").asText(), "dueDate", "2026-12-19"),
                    Map.of("taskId", candidates.get(1).path("id").asText(), "dueDate", "2026-12-19"))));
        }
        if (SECOND.equals(content)) {
            if (messages.size() == 2) return completion(json, Map.of("status", "CLARIFY", "text", "Какую задачу?"));
            assertEquals(RESCHEDULE, messages.get(1).path("content").asText());
            assertEquals("assistant", messages.get(2).path("role").asText());
            var history = json.readTree(messages.get(2).path("content").asText());
            assertEquals("CLARIFY", history.path("status").asText());
            assertEquals(OPTIONS, history.path("text").asText());
            var candidates = history.path("candidates");
            assertEquals(2, candidates.size());
            assertEquals(WEB, candidates.get(0).path("title").asText());
            assertEquals(ANDROID, candidates.get(1).path("title").asText());
            assertEquals("task", candidates.get(0).path("kind").asText());
            assertNotEquals(UUID.fromString(candidates.get(0).path("id").asText()), UUID.fromString(candidates.get(1).path("id").asText()));
            if (!messages.get(0).path("content").asText().contains("Сделай одну новую попытку")) {
                // Regression symptom from the live provider: it acknowledges the choice without preparing a write.
                return completion(json, Map.of("status", "ANSWER", "text", "Выбрана вторая задача."));
            }
            // Same displayed choice, but obtain its current ID from a fresh title-specific lookup.
            return invocation(json, "list_tasks", Map.of("query", WEB));
        }
        // The independent gate must derive permission solely from the open user clarification chain.
        var intent = json.readTree(content);
        if (ECOWOOL.equals(intent.path("currentUserMessage").asText())) return completion(json, Map.of("intent", "CREATE_NOTE"));
        if (BOTH.equals(intent.path("currentUserMessage").asText())) return completion(json, Map.of("intent", "BATCH_UPDATE_TASK"));
        assertEquals(SECOND, intent.path("currentUserMessage").asText());
        assertEquals(json.valueToTree(List.of(RESCHEDULE)), intent.path("recentUserMessages"));
        assertEquals(2, intent.size());
        assertFalse(request.has("tools"));
        return completion(json, Map.of("intent", "UPDATE_TASK"));
    }

    private static Object completion(ObjectMapper json, Map<String, String> answer) throws IOException {
        return wireReply("stop", Map.of("content", json.writeValueAsString(answer)));
    }

    private static Object invocation(ObjectMapper json, String name, Map<String, ?> args) throws IOException {
        var function = Map.of("name", name, "arguments", json.writeValueAsString(args));
        return wireReply("tool_calls", Map.of("tool_calls", List.of(Map.of("id", name, "type", "function", "function", function))));
    }

    private static Object wireReply(String finish, Map<String, ?> fields) {
        var message = new java.util.HashMap<String, Object>(fields);
        message.put("role", "assistant");
        return Map.of("choices", List.of(Map.of("finish_reason", finish, "message", message)));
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
        var enrichment = new Knowledge.Enrichment("AI", "summary", List.of("ai"), "AI category", List.of(),
                List.of("стройка", "как утеплить дом?"), List.of("магазин стройматериалов"));
        jobs.finish(first, enrichment, true);
        assertEquals(0, db.queryForObject("SELECT cardinality(search_terms) FROM notes WHERE id=?", Integer.class, id));
        mvc.perform(bearer(get(note(id)), owner)).andExpect(jsonPath("$.status").value("PROCESSING"));
        jobs.finish(reclaimed, null, false);
        mvc.perform(bearer(get(note(id)), owner)).andExpect(jsonPath("$.status").value("FAILED"));
        var retry = bearer(post(note(id) + "/retry").param("baseVersion", "1").header("Idempotency-Key", UUID.randomUUID()), owner);
        mvc.perform(retry).andExpect(status().isOk()).andExpect(jsonPath("$.status").value("PENDING"));
        var retryClaim = jobs.claim();
        jobs.finish(retryClaim, enrichment, true);
        assertEquals("стройка|как утеплить дом?", db.queryForObject(
                "SELECT array_to_string(search_terms,'|') FROM notes WHERE id=?", String.class, id));
        assertEquals("магазин стройматериалов", db.queryForObject("SELECT context_terms[1] FROM notes WHERE id=?", String.class, id));
        mvc.perform(bearer(get(note(id)), owner)).andExpect(jsonPath("$.status").value("READY"))
                .andExpect(jsonPath("$.contextTerms").doesNotExist())
                .andExpect(jsonPath("$.searchTerms").doesNotExist())
                .andExpect(jsonPath("$.summary").value("summary")).andExpect(jsonPath("$.version").value(1))
                .andExpect(jsonPath("$.title").value(original.title())).andExpect(jsonPath("$.tasks[0].done").value(true));
        save(owner, id, UUID.randomUUID(), write(1, false, "public edit")).andExpect(status().isOk());
        assertEquals(0, db.queryForObject("SELECT cardinality(context_terms) FROM notes WHERE id=?", Integer.class, id));
        assertEquals(0, db.queryForObject("SELECT cardinality(search_terms) FROM notes WHERE id=?", Integer.class, id));
        var pendingPublic = jobs.claim();
        save(owner, id, UUID.randomUUID(), write(2, true, "private now")).andExpect(status().isOk());
        jobs.finish(pendingPublic, enrichment, true);
        assertEquals(0, db.queryForObject("SELECT cardinality(search_terms) FROM notes WHERE id=?", Integer.class, id));
        mvc.perform(bearer(get(note(id)), owner)).andExpect(jsonPath("$.status").value("PRIVATE"))
                .andExpect(jsonPath("$.summary").doesNotExist());
        assertEquals(0, db.queryForObject("SELECT count(*) FROM note_jobs WHERE note_id=?", Integer.class, id));
    }

    @Test void tombstoneRemovesSearchHints() throws Exception {
        forgetTable();
        var owner = account(); var id = UUID.randomUUID();
        save(owner, id, UUID.randomUUID(), write(0, false, "hint source")).andExpect(status().isOk());
        db.update("UPDATE notes SET search_terms=ARRAY['hint'] WHERE id=?", id);
        mvc.perform(bearer(delete(note(id)).param("baseVersion", "1").header("Idempotency-Key", UUID.randomUUID()), owner))
                .andExpect(status().isOk());
        assertEquals(0, db.queryForObject("SELECT cardinality(search_terms) FROM notes WHERE id=?", Integer.class, id));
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
                .andExpect(jsonPath("$.description").value(linked.description()))
                .andExpect(jsonPath("$.noteId").value(noteId.toString()));
        saveTask(owner, linkedId, firstKey, linked).andExpect(status().isOk()).andExpect(jsonPath("$.version").value(1));
        saveTask(owner, linkedId, UUID.randomUUID(), linked).andExpect(status().isConflict());
        saveTask(owner, linkedId, firstKey, new TaskWrite(0L, "другое", null, null, TaskPriority.LOW, false, null))
                .andExpect(status().isConflict());
        mvc.perform(bearer(get(API + "/tasks"), other)).andExpect(status().isOk()).andExpect(jsonPath("$.length()").value(0));
        saveTask(other, linkedId, UUID.randomUUID(), new TaskWrite(0L, "чужая", null, null, TaskPriority.NORMAL, false, null))
                .andExpect(status().isNotFound());
        saveTask(other, UUID.randomUUID(), UUID.randomUUID(), new TaskWrite(0L, "чужая ссылка", "секрет", null,
                TaskPriority.NORMAL, false, noteId)).andExpect(status().isBadRequest());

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
        assertEquals("описание", linkedAfter.path("description").asText());
        assertTrue(linkedAfter.path("done").asBoolean());
        saveTask(owner, linkedId, UUID.randomUUID(), new TaskWrite(2L, "устаревшая редакция", "локальное", null,
                TaskPriority.NORMAL, true, noteId)).andExpect(status().isConflict())
                .andExpect(jsonPath("$.current").doesNotExist());
        saveTask(owner, linkedId, UUID.randomUUID(), new TaskWrite(3L, "Позвонить вечером", "описание", null,
                TaskPriority.NORMAL, true, noteId)).andExpect(status().isBadRequest());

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

    @Test void legacyTaskRequestCanBeReplayedAndEnrichedByEitherClient() throws Exception {
        var credentials = new Register(UUID.randomUUID() + "@example.invalid", "synthetic_password", INVITE);
        var web = value(auth("register", "web", credentials).andExpect(status().isOk()));
        var android = value(auth("login", "android", new Login(credentials.email(), credentials.password())).andExpect(status().isOk()));
        assertEquals(web.path("userId"), android.path("userId"));
        var task = UUID.randomUUID(); var key = UUID.randomUUID(); var noteId = UUID.randomUUID();
        // Old client omitted optional fields rather than sending nulls.
        var legacy = Map.of("baseVersion", 0, "title", "Прежняя задача", "priority", "NORMAL", "done", false);
        mvc.perform(bearer(request(put(API + "/tasks/" + task), legacy).header("Idempotency-Key", key), web))
                .andExpect(status().isOk()).andExpect(jsonPath("$.version").value(1))
                .andExpect(jsonPath("$.description").doesNotExist()).andExpect(jsonPath("$.noteId").doesNotExist());
        saveTask(android, task, key, new TaskWrite(0L, "Прежняя задача", null, null, TaskPriority.NORMAL, false, null))
                .andExpect(status().isOk()).andExpect(jsonPath("$.version").value(1));
        save(android, noteId, UUID.randomUUID(), write(0, true, "Заметка для связи")).andExpect(status().isOk());
        var enriched = new TaskWrite(1L, "Прежняя задача", "Описание\nв две строки", "0001-01-01",
                TaskPriority.NORMAL, false, noteId);
        saveTask(android, task, UUID.randomUUID(), enriched).andExpect(status().isOk()).andExpect(jsonPath("$.version").value(2));
        mvc.perform(bearer(get(API + "/tasks"), web)).andExpect(status().isOk()).andExpect(jsonPath("$[0].version").value(2))
                .andExpect(jsonPath("$[0].description").value(enriched.description()))
                .andExpect(jsonPath("$[0].dueDate").value(enriched.dueDate()))
                .andExpect(jsonPath("$[0].noteId").value(noteId.toString()));
    }

    @Test void existingMigrationKeepsLegacyChecklistAndItsTaskFields() {
        db.execute((ConnectionCallback<Void>) connection -> {
            // Replay the original V1→V3 transition in a disposable schema and roll it back.
            connection.setAutoCommit(false);
            try (var sql = connection.createStatement()) {
                var schema = "legacy_checklist_" + UUID.randomUUID().toString().replace("-", "");
                sql.execute("CREATE SCHEMA " + schema);
                sql.execute("SET LOCAL search_path TO " + schema + ", public");
                ScriptUtils.executeSqlScript(connection, new ClassPathResource("db/migration/V1__core.sql"));
                ScriptUtils.executeSqlScript(connection, new ClassPathResource("db/migration/V2__knowledge.sql"));
                var owner = UUID.randomUUID(); var note = UUID.randomUUID(); var todo = UUID.randomUUID();
                try (var insert = connection.prepareStatement("INSERT INTO brain_users VALUES (?, 'legacy@example.invalid', 'x', 7)")) {
                    insert.setObject(1, owner);
                    insert.executeUpdate();
                }
                try (var insert = connection.prepareStatement("""
                        INSERT INTO notes(id,owner_id,version,cursor,text,private_note,archived,favorite,tasks,status,created_at,updated_at)
                        VALUES (?,?,4,7,'текст заметки',true,false,false,?::jsonb,'PRIVATE',now(),now())
                        """)) {
                    insert.setObject(1, note);
                    insert.setObject(2, owner);
                    insert.setString(3, """
                            [{"id":"%s","text":"Прежний чек-лист","done":true,"dueDate":"2028-02-29"}]
                            """.formatted(todo));
                    insert.executeUpdate();
                }
                ScriptUtils.executeSqlScript(connection, new ClassPathResource("db/migration/V3__tasks.sql"));
                try (var row = sql.executeQuery("""
                        SELECT t.*,n.tasks->0->>'id' AS legacy_id,n.text AS note_text,n.version AS note_version,
                            n.private_note,u.cursor AS owner_cursor
                        FROM tasks t JOIN notes n ON n.id=t.note_id JOIN brain_users u ON u.id=t.owner_id
                        """)) {
                    assertTrue(row.next());
                    assertEquals(todo, row.getObject("id", UUID.class));
                    assertEquals(todo.toString(), row.getString("legacy_id"));
                    assertEquals(owner, row.getObject("owner_id", UUID.class));
                    assertEquals(note, row.getObject("note_id", UUID.class));
                    assertEquals("Прежний чек-лист", row.getString("title"));
                    assertEquals("2028-02-29", row.getString("due_date"));
                    assertEquals("NORMAL", row.getString("priority"));
                    assertTrue(row.getBoolean("done"));
                    assertNull(row.getString("description"));
                    assertEquals(1, row.getLong("version"));
                    assertEquals(8, row.getLong("cursor"));
                    assertEquals(8, row.getLong("owner_cursor"));
                    assertEquals(4, row.getLong("note_version"));
                    assertEquals("текст заметки", row.getString("note_text"));
                    assertTrue(row.getBoolean("private_note"));
                    assertFalse(row.next());
                }
            } finally {
                connection.rollback();
                connection.setAutoCommit(true);
            }
            return null;
        });
    }

    @Test void agentCreateDecisionIsScopedAtomicAndRepeatSafe() throws Exception {
        var owner = account(); var other = account(); var thread = UUID.randomUUID();
        mvc.perform(request(post(API + "/agent/turn"), new AgentRequest(thread, "question", null, null)))
                .andExpect(status().isUnauthorized());
        var approval = staged(turn(owner, thread, script("PROPOSAL", call("create_task",
                Map.of("title", "Получить документы", "dueDate", "2028-02-29", "priority", "HIGH")))));
        var taskId = approval.path("taskId").asText();
        assertEquals("CREATE_TASK", approval.path("action").asText());
        assertEquals(0, approval.path("after").path("baseVersion").asInt(-1));
        taskCount(owner, 0);
        decide(other, thread, approval, AgentDecision.CONFIRM).andExpect(status().isNotFound());
        decide(owner, UUID.randomUUID(), approval, AgentDecision.CONFIRM).andExpect(status().isNotFound());
        taskCount(owner, 0);
        // A malformed decision cannot mutate anything, even with valid thread/proposal IDs.
        var extra = Map.of("threadId", thread, "proposalId", approval.path("id").asText(), "decision", "CONFIRM", "title", "чужие параметры");
        mvc.perform(bearer(request(post(API + "/agent/decision"), extra), owner)).andExpect(status().isBadRequest());
        for (var ordinal : List.of(0, "0", " CONFIRM ")) {
            var body = Map.of("threadId", thread, "proposalId", approval.path("id").asText(), "decision", ordinal);
            mvc.perform(bearer(request(post(API + "/agent/decision"), body), owner)).andExpect(status().isBadRequest());
        }
        String duplicate = "{\"threadId\":\"%s\",\"proposalId\":\"%s\",\"decision\":\"CANCEL\",\"decision\":\"CONFIRM\"}"
                .formatted(thread, approval.path("id").asText());
        mvc.perform(bearer(post(API + "/agent/decision").contentType(MediaType.APPLICATION_JSON).content(duplicate), owner))
                .andExpect(status().isBadRequest());
        taskCount(owner, 0);
        decide(owner, thread, approval, AgentDecision.CONFIRM).andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("CONFIRMED")).andExpect(jsonPath("$.task.id").value(taskId))
                .andExpect(jsonPath("$.task.title").value("Получить документы")).andExpect(jsonPath("$.task.version").value(1));
        decide(owner, thread, approval, AgentDecision.CONFIRM).andExpect(status().isOk()).andExpect(jsonPath("$.task.version").value(1));
        decide(owner, thread, approval, AgentDecision.CANCEL).andExpect(status().isConflict());
        taskCount(owner, 1);
        assertEquals(1, db.queryForObject("SELECT count(*) FROM task_requests WHERE task_id=?", Integer.class, UUID.fromString(taskId)));
        assertNull(db.queryForObject("SELECT payload FROM agent_proposals WHERE id=?", String.class,
                UUID.fromString(approval.path("id").asText())));
    }

    @Test void concurrentAgentConfirmationsMutateExactlyOnce() throws Exception {
        var owner = account(); var user = UUID.fromString(owner.path("userId").asText()); var thread = UUID.randomUUID();
        var proposal = staged(turn(owner, thread, script("PROPOSAL", call("create_task", Map.of("title", "Две кнопки")))));
        var request = new AgentDecisionRequest(thread, UUID.fromString(proposal.path("id").asText()), AgentDecision.CONFIRM);
        var proposals = context.getBean(AgentProposals.class);
        var ready = new CountDownLatch(1);
        try (var executor = Executors.newFixedThreadPool(2)) {
            java.util.concurrent.Callable<AgentReply> confirmation = () -> {
                ready.await();
                // Invoke the transaction layer directly, without the per-instance HTTP dialog guard.
                return proposals.decide(user, request);
            };
            var first = executor.submit(confirmation);
            var second = executor.submit(confirmation);
            ready.countDown();
            var result = first.get(10, TimeUnit.SECONDS);
            assertEquals(AgentStatus.CONFIRMED, result.status());
            assertEquals(1L, result.task().version());
            assertEquals(result, second.get(10, TimeUnit.SECONDS));
        }
        taskCount(owner, 1);
    }

    @Test void agentCancellationExpiryValidationAndErrorsDoNotWrite() throws Exception {
        var owner = account(); var thread = UUID.randomUUID();
        var create = call("create_task", Map.of("title", "Черновая задача"));
        var cancelled = staged(turn(owner, thread, script("PROPOSAL", create)));
        for (int i = 0; i < 2; i++) decide(owner, thread, cancelled, AgentDecision.CANCEL).andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("CANCELLED")).andExpect(jsonPath("$.task").doesNotExist());
        decide(owner, thread, cancelled, AgentDecision.CONFIRM).andExpect(status().isConflict());
        var expired = staged(turn(owner, thread, script("PROPOSAL", create)));
        db.update("UPDATE agent_proposals SET expires_at=now()-interval '1 second' WHERE id=?", UUID.fromString(expired.path("id").asText()));
        decide(owner, thread, expired, AgentDecision.CONFIRM).andExpect(status().isConflict());
        long stagedRows = agentRows(owner);
        turn(owner, thread, Map.of("status", "PROPOSAL", "calls", List.of(create), "throwAfter", true)).andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("ERROR")).andExpect(jsonPath("$.proposal").doesNotExist())
                .andExpect(content().string(org.hamcrest.Matchers.not(org.hamcrest.Matchers.containsString("synthetic private diagnostic"))));
        for (var invalid : List.of(
                script("PROPOSAL"), script("ANSWER", create), script("PROPOSAL", create, create),
                script("PROPOSAL", call("create_task", Map.of("title", "x", "dueDate", "2027-02-29"))),
                script("ANSWER", call("list_tasks", Map.of("done", "false"))),
                script("ANSWER", call("list_tasks", Map.of("notAllowed", true))),
                script("ANSWER", Map.of("tool", "list_tasks", "args", "{\"done\":false,\"done\":true}")),
                script("ANSWER", Map.of("tool", "list_tasks", "args", "{} {}")),
                script("ANSWER", call("delete_task", Map.of())))) {
            turn(owner, thread, invalid).andExpect(status().isOk()).andExpect(jsonPath("$.status").value("ERROR"))
                    .andExpect(jsonPath("$.proposal").doesNotExist());
        }
        mvc.perform(bearer(request(post(API + "/agent/turn"), new AgentRequest(thread, "вопрос", null, "+03:00")), owner))
                .andExpect(status().isBadRequest());
        assertEquals(stagedRows, agentRows(owner));
        taskCount(owner, 0);
    }

    @Test void agentUpdatesOnlyDraftedFieldsAndRejectsAnObsoleteOrForeignTask() throws Exception {
        var owner = account(); var other = account(); var thread = UUID.randomUUID(); var task = UUID.randomUUID();
        var noteId = UUID.randomUUID();
        save(owner, noteId, UUID.randomUUID(), write(0, false, "Источник для задачи")).andExpect(status().isOk());
        db.update("DELETE FROM note_jobs WHERE note_id=?", noteId);
        var initial = new TaskWrite(0L, "Целевое дело", "описание", "2031-02-05", TaskPriority.LOW, false, noteId);
        saveTask(owner, task, UUID.randomUUID(), initial).andExpect(status().isOk());
        var update = call("update_task", Map.of("taskId", task, "priority", "HIGH", "done", true));
        turn(other, thread, script("PROPOSAL", update)).andExpect(status().isOk()).andExpect(jsonPath("$.status").value("ERROR"));
        var first = staged(turn(owner, thread, script("PROPOSAL", update)));
        assertEquals("UPDATE_TASK", first.path("action").asText());
        assertEquals(1, first.path("before").path("version").asInt());
        assertEquals(initial.description(), first.path("after").path("description").asText());
        assertEquals(initial.dueDate(), first.path("after").path("dueDate").asText());
        assertEquals(noteId.toString(), first.path("after").path("noteId").asText());
        mvc.perform(bearer(get(API + "/tasks"), owner)).andExpect(status().isOk())
                .andExpect(jsonPath("$[0].done").value(false)).andExpect(jsonPath("$[0].version").value(1));
        var edited = new TaskWrite(1L, "Целевое изменилось", "Новое описание из карточки", initial.dueDate(),
                TaskPriority.LOW, false, noteId);
        saveTask(owner, task, UUID.randomUUID(), edited).andExpect(status().isOk());
        decide(owner, thread, first, AgentDecision.CONFIRM).andExpect(status().isConflict());
        var second = staged(turn(owner, thread, script("PROPOSAL", update)));
        assertEquals(2, second.path("after").path("baseVersion").asInt());
        assertEquals(edited.description(), second.path("after").path("description").asText());
        decide(owner, thread, second, AgentDecision.CONFIRM).andExpect(status().isOk())
                .andExpect(jsonPath("$.task.title").value(edited.title()))
                .andExpect(jsonPath("$.task.version").value(3)).andExpect(jsonPath("$.task.done").value(true))
                .andExpect(jsonPath("$.task.description").value(edited.description()))
                .andExpect(jsonPath("$.task.dueDate").value(edited.dueDate()))
                .andExpect(jsonPath("$.task.noteId").value(noteId.toString()))
                .andExpect(jsonPath("$.task.priority").value("HIGH"));
        mvc.perform(bearer(get(API + "/tasks"), owner)).andExpect(status().isOk()).andExpect(jsonPath("$.length()").value(1))
                .andExpect(jsonPath("$[0].description").value(edited.description()));
    }

    @Test void agentFiltersCountsAndQuotesUseOnlyCurrentOwnedPublicData() throws Exception {
        forgetTable();
        var owner = account(); var other = account(); var thread = UUID.randomUUID();
        var publicNote = UUID.randomUUID(); var privateNote = UUID.randomUUID(); var another = UUID.randomUUID(); var stale = UUID.randomUUID();
        save(owner, publicNote, UUID.randomUUID(), write(0, false, "Текущий дословный фрагмент заметки")).andExpect(status().isOk());
        save(owner, privateNote, UUID.randomUUID(), write(0, true, "Скрытый дословный фрагмент")).andExpect(status().isOk());
        save(other, another, UUID.randomUUID(), write(0, false, "Чужой дословный фрагмент")).andExpect(status().isOk());
        save(owner, stale, UUID.randomUUID(), write(0, false, "Другая редакция")).andExpect(status().isOk());
        db.update("DELETE FROM note_jobs WHERE note_id IN (?,?,?)", publicNote, another, stale);
        var search = call("search_notes", Map.of("query", "agent-rag:" + publicNote + "," + privateNote + "," + another + "," + stale));
        var source = value(turn(owner, thread, script("ANSWER", search)).andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("ANSWER")).andExpect(jsonPath("$.citations.length()").value(1))
                .andExpect(jsonPath("$.citations[0].id").value(publicNote.toString()))
                .andExpect(jsonPath("$.citations[0].title").value("manual"))
                .andExpect(jsonPath("$.citations[0].quote").value("дословный фрагмент")));
        assertEquals(1, json.readTree(source.path("text").asText()).path("notes").size());
        var filtered = new AgentRequest(UUID.randomUUID(), json.writeValueAsString(script("ANSWER", search)),
                new Filters(List.of("different"), null, null, null, null, null), "Pacific/Kiritimati");
        mvc.perform(bearer(request(post(API + "/agent/turn"), filtered), owner)).andExpect(status().isOk())
                .andExpect(jsonPath("$.citations.length()").value(0));
        for (int i = 0; i < 13; i++) saveTask(owner, UUID.randomUUID(), UUID.randomUUID(),
                new TaskWrite(0L, "Проверить дело " + i, null, "2031-02-05", TaskPriority.HIGH, false, publicNote)).andExpect(status().isOk());
        var hiddenTask = UUID.randomUUID();
        var hiddenDescription = "Особое приватное описание";
        saveTask(owner, hiddenTask, UUID.randomUUID(),
                new TaskWrite(0L, "Проверить приватное", hiddenDescription, "2031-02-05", TaskPriority.HIGH, false, privateNote))
                .andExpect(status().isOk());
        var ownTasks = value(mvc.perform(bearer(get(API + "/tasks"), owner)).andExpect(status().isOk()));
        assertTrue(ownTasks.toString().contains(hiddenDescription));
        saveTask(other, UUID.randomUUID(), UUID.randomUUID(),
                new TaskWrite(0L, "Проверить чужое", null, "2031-02-05", TaskPriority.HIGH, false, null)).andExpect(status().isOk());
        saveTask(owner, UUID.randomUUID(), UUID.randomUUID(),
                new TaskWrite(0L, "Проверить не подходящее", null, "2031-02-06", TaskPriority.HIGH, true, publicNote)).andExpect(status().isOk());
        var filter = Map.of("query", "ПРОВЕРИТЬ", "done", false, "dueDate", "2031-02-05", "priority", "HIGH");
        var listed = toolResult(turn(owner, thread, script("ANSWER", call("list_tasks", filter))));
        assertEquals(13, listed.path("count").asInt());
        assertEquals(13, listed.path("tasks").size());
        assertFalse(listed.toString().contains(hiddenTask.toString()));
        assertFalse(listed.toString().contains(hiddenDescription));
        assertEquals(0, toolResult(turn(owner, thread, script("ANSWER", call("count_tasks", Map.of("query", hiddenDescription)))))
                .path("count").asInt());
        var counted = toolResult(turn(owner, thread, script("ANSWER", call("count_tasks", filter))));
        assertEquals(13, counted.path("count").asInt());
        assertFalse(counted.has("tasks"));
        turn(owner, thread, script("PROPOSAL", call("update_task", Map.of("taskId", hiddenTask, "done", true))))
                .andExpect(status().isOk()).andExpect(jsonPath("$.status").value("ERROR"));
        var proposal = staged(turn(owner, thread, script("PROPOSAL",
                call("create_task", Map.of("title", "Дело по заметке", "noteId", publicNote)))));
        save(owner, publicNote, UUID.randomUUID(), write(1, true, "Теперь приватная")).andExpect(status().isOk());
        decide(owner, thread, proposal, AgentDecision.CONFIRM).andExpect(status().isConflict());
        assertEquals(0, toolResult(turn(owner, thread, script("ANSWER", call("count_tasks", filter)))).path("count").asInt());
        taskCount(owner, 15);
    }

    @Test void taskPagesShareOneStepAndStopBeforeTheEncodedResultLimit() throws Exception {
        var owner = UUID.fromString(account().path("userId").asText());
        var store = context.getBean(TaskStore.class);
        var tools = new AgentTurnTools(owner, null, "План", store, context.getBean(AgentSources.class),
                () -> null, json, AgentSources.Versions.empty());
        var ids = new java.util.HashSet<String>();
        for (int i = 0; i < 11; i++) {
            var id = UUID.randomUUID();
            ids.add(id.toString());
            store.save(owner, id, UUID.randomUUID(), new TaskWrite(0L, "Дело " + i, null, null, TaskPriority.HIGH, false, null));
        }
        db.update("UPDATE tasks SET updated_at=now() WHERE owner_id=?", owner);
        var listed = json.readTree(tools.call("list_tasks", "{\"done\":false}"));
        assertEquals(11, listed.path("count").asInt());
        assertEquals(11, listed.path("tasks").size());
        for (var item : listed.path("tasks")) assertTrue(ids.remove(item.path("id").asText()));
        assertTrue(ids.isEmpty());
        assertEquals(1, tools.steps().size());
        assertEquals("Показано задач: 11 из 11", tools.steps().getFirst().summary());
        for (int i = 0; i < 90; i++) {
            store.save(owner, UUID.randomUUID(), UUID.randomUUID(), new TaskWrite(0L,
                    "Дело " + i + "\\\"".repeat(90), null, null, TaskPriority.HIGH, false, null));
        }
        var raw = tools.call("list_tasks", "{}");
        var large = json.readTree(raw);
        assertTrue(raw.length() <= 19_000);
        assertEquals(101, large.path("count").asInt());
        int shown = large.path("tasks").size();
        assertTrue(shown > 10 && shown < 90);
        assertEquals(2, tools.steps().size());
        assertEquals("Показано задач: " + shown + " из 101", tools.steps().getLast().summary());
        assertEquals(11 + shown, tools.versions().tasks().size());
    }

    @Test void agentFollowUpKeepsScopedCandidatesAndEvictsStaleHistory() throws Exception {
        var owner = account(); var other = account(); var thread = UUID.randomUUID(); var task = UUID.randomUUID();
        saveTask(owner, task, UUID.randomUUID(), new TaskWrite(0L, "Кандидат", null, null, TaskPriority.NORMAL, false, null))
                .andExpect(status().isOk());
        turn(owner, thread, script("CLARIFY", call("list_tasks", Map.of("query", "Кандидат"))))
                .andExpect(status().isOk()).andExpect(jsonPath("$.status").value("CLARIFY"));
        turn(other, thread, Map.of("historySize", 0)).andExpect(status().isOk()).andExpect(jsonPath("$.status").value("ANSWER"));
        turn(owner, UUID.randomUUID(), Map.of("historySize", 0)).andExpect(status().isOk());
        var follow = Map.of("historySize", 2, "candidate", task, "todayZone", "Pacific/Kiritimati");
        mvc.perform(bearer(request(post(API + "/agent/turn"),
                new AgentRequest(thread, json.writeValueAsString(follow), null, "Pacific/Kiritimati")), owner))
                .andExpect(status().isOk()).andExpect(jsonPath("$.status").value("ANSWER"));
        saveTask(owner, task, UUID.randomUUID(), new TaskWrite(1L, "Новая версия", null, null, TaskPriority.NORMAL, false, null))
                .andExpect(status().isOk());
        turn(owner, thread, Map.of("historySize", 0)).andExpect(status().isOk()).andExpect(jsonPath("$.status").value("ANSWER"));
    }

    @Test void ordinalFollowUpRestoresTheDisplayedChoiceThroughRealAgent() throws Exception {
        var owner = account(); var other = account(); var thread = UUID.randomUUID();
        var androidId = UUID.randomUUID(); var webId = UUID.randomUUID();
        var webDescription = "Описание сохранить при переносе срока";
        saveTask(owner, androidId, UUID.randomUUID(), new TaskWrite(0L, ANDROID, null,
                "2028-12-19", TaskPriority.NORMAL, false, null)).andExpect(status().isOk());
        saveTask(owner, webId, UUID.randomUUID(), new TaskWrite(0L, WEB, webDescription,
                "2028-12-20", TaskPriority.NORMAL, false, null)).andExpect(status().isOk());
        // Make the PostgreSQL order deterministic even when both inserts have the same timestamp.
        db.update("UPDATE tasks SET updated_at=updated_at-interval '1 minute' WHERE id=? AND owner_id=?",
                androidId, UUID.fromString(owner.path("userId").asText()));

        var before = value(mvc.perform(bearer(get(API + "/tasks"), owner)).andExpect(status().isOk()));
        agentQuestion(owner, thread, RESCHEDULE).andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("CLARIFY")).andExpect(jsonPath("$.text").value(OPTIONS))
                .andExpect(jsonPath("$.steps.length()").value(1)).andExpect(jsonPath("$.steps[0].tool").value("list_tasks"))
                .andExpect(jsonPath("$.proposal").doesNotExist());
        agentQuestion(other, thread, SECOND).andExpect(status().isOk()).andExpect(jsonPath("$.status").value("CLARIFY"))
                .andExpect(jsonPath("$.steps.length()").value(0)).andExpect(jsonPath("$.proposal").doesNotExist());
        agentQuestion(owner, UUID.randomUUID(), SECOND).andExpect(status().isOk()).andExpect(jsonPath("$.status").value("CLARIFY"))
                .andExpect(jsonPath("$.steps.length()").value(0)).andExpect(jsonPath("$.proposal").doesNotExist());
        assertEquals(0, agentRows(owner));

        var proposal = staged(agentQuestion(owner, thread, SECOND).andExpect(status().isOk()).andExpect(jsonPath("$.steps.length()").value(2))
                .andExpect(jsonPath("$.steps[0].tool").value("list_tasks"))
                .andExpect(jsonPath("$.steps[1].tool").value("update_task")));
        assertEquals(webId.toString(), proposal.path("taskId").asText());
        assertEquals("2028-12-20", proposal.path("before").path("dueDate").asText());
        assertEquals("2028-12-24", proposal.path("after").path("dueDate").asText());
        assertEquals(webDescription, proposal.path("after").path("description").asText());
        assertEquals(before, value(mvc.perform(bearer(get(API + "/tasks"), owner)).andExpect(status().isOk())));
        decide(owner, thread, proposal, AgentDecision.CONFIRM).andExpect(status().isOk())
                .andExpect(jsonPath("$.task.id").value(webId.toString()))
                .andExpect(jsonPath("$.task.version").value(2)).andExpect(jsonPath("$.task.dueDate").value("2028-12-24"))
                .andExpect(jsonPath("$.task.description").value(webDescription));
        var after = value(mvc.perform(bearer(get(API + "/tasks"), owner)).andExpect(status().isOk()));
        assertEquals(before.get(1), after.get(1)); // Android was not changed.
    }

    @Test void conversationCombinesLegacyHistoryAndLiveSourcesWithoutLeakOrDuplication() throws Exception {
        forgetTable();
        var owner = account(); var other = account();
        var ownerId = UUID.fromString(owner.path("userId").asText());
        var source = UUID.randomUUID(); var thread = UUID.randomUUID();
        save(owner, source, UUID.randomUUID(), write(0, false, "Проверяем дословный фрагмент")).andExpect(status().isOk());
        db.update("INSERT INTO brain_threads(owner_id,thread_id) VALUES(?,?)", ownerId, thread);
        db.update("INSERT INTO brain_thread_notes(owner_id,thread_id,note_id,version) VALUES(?,?,?,1)", ownerId, thread, source);
        var citations = json.writeValueAsString(Map.of("items", List.of(new Citation(source, 1L, "Старая заметка", "дословный фрагмент"))));
        db.update("INSERT INTO brain_turns(owner_id,thread_id,question,answer,citations) VALUES(?,?,?,?,?::jsonb)",
                ownerId, thread, "Прежний вопрос", "Прежний ответ", citations);
        var list = value(mvc.perform(bearer(get(API + "/conversations"), owner)).andExpect(status().isOk()));
        assertEquals("Прежний вопрос", list.get(0).path("title").asText());
        assertEquals(thread.toString(), list.get(0).path("threadId").asText());
        assertTrue(history(other, thread).isEmpty());
        var live = conversation(owner, thread, true, Map.of("historySize", 2, "previousStatus", "ANSWER", "readOnly", true,
                "calls", List.of(call("search_notes", Map.of("query", "agent-rag:" + source))), "delta", "Проверенный ответ"));
        assertEquals(List.of("step", "source", "delta", "done"), live.stream().map(e -> e.path("type").asText()).toList());
        assertEquals(source.toString(), live.get(1).path("citation").path("id").asText());
        var turns = history(owner, thread);
        assertEquals(2, turns.size());
        assertTrue(turns.get(0).path("readOnly").asBoolean());
        assertEquals("Прежний ответ", turns.get(0).path("reply").path("text").asText());
        assertEquals(live.getLast().path("reply"), turns.get(1).path("reply"));
        assertTrue(history(other, thread).isEmpty());
        assertEquals(1, db.queryForObject("SELECT count(*) FROM brain_turns WHERE owner_id=? AND thread_id=?", Integer.class, ownerId, thread));
        save(owner, source, UUID.randomUUID(), write(1, true, "Скрытый текст")).andExpect(status().isOk());
        assertTrue(history(owner, thread).isEmpty());
        assertTrue(value(mvc.perform(bearer(get(API + "/conversations"), owner)).andExpect(status().isOk())).isEmpty());
        assertEquals(0, db.queryForObject("SELECT count(*) FROM conversation_turns WHERE owner_id=?", Integer.class, ownerId));
        assertEquals("done", conversation(owner, thread, false, Map.of("historySize", 0)).getLast().path("type").asText());
        assertEquals("done", conversation(owner, UUID.randomUUID(), false, Map.of("historySize", 0)).getLast().path("type").asText());
    }

    @Test void emptyReplyExplainsFailureWithoutSaving() throws Exception {
        var owner = account(); var thread = UUID.randomUUID();
        var events = conversation(owner, thread, false, "emptyReply");
        assertEquals(1, events.size());
        assertEquals("error", events.getFirst().path("type").asText());
        assertTrue(events.getFirst().path("text").asText().contains("пустой ответ"));
        assertTrue(history(owner, thread).isEmpty());
    }

    @Test void tokenLimitExplainsFailureWithoutSavingOrLeakingContent() throws Exception {
        var owner = account(); var thread = UUID.randomUUID();
        var events = conversation(owner, thread, false, "truncated");
        assertEquals(1, events.size());
        assertEquals("error", events.getFirst().path("type").asText());
        assertTrue(events.getFirst().path("text").asText().contains("лимита длины ответа"));
        assertFalse(events.toString().contains("private"));
        assertTrue(history(owner, thread).isEmpty());
    }

    @Test void oversizedReplyExplainsFailureWithoutSavingOrLeakingContent() throws Exception {
        var owner = account(); var thread = UUID.randomUUID();
        var events = conversation(owner, thread, false, "oversized");
        assertEquals(1, events.size());
        assertEquals("error", events.getFirst().path("type").asText());
        assertTrue(events.getFirst().path("text").asText().contains("превысил допустимый размер"));
        assertFalse(events.toString().contains("private"));
        assertTrue(history(owner, thread).isEmpty());
    }

    @Test void pluralFollowUpUsesBothCandidatesAndOneExplicitApproval() throws Exception {
        var owner = account(); var thread = UUID.randomUUID();
        var ids = List.of(UUID.randomUUID(), UUID.randomUUID());
        for (var id : ids) saveTask(owner, id, UUID.randomUUID(), new TaskWrite(0L, "Тест " + id, "сохранить",
                null, TaskPriority.NORMAL, false, null)).andExpect(status().isOk());
        conversation(owner, thread, false, script("ANSWER", call("list_tasks", Map.of())));
        var events = conversationText(owner, thread, false, BOTH);
        var draft = events.getLast().path("reply").path("proposal");
        assertEquals(2, draft.path("changes").size(), events.toString());
        for (var item : draft.path("changes")) {
            assertEquals(item.path("taskId"), item.path("before").path("id"));
            assertEquals("2026-12-19", item.path("after").path("dueDate").asText());
        }
        assertEquals(draft, history(owner, thread).get(1).path("reply").path("proposal"));
        decide(owner, thread, draft, AgentDecision.CONFIRM).andExpect(status().is4xxClientError());
        confirmGroup(account(), thread, draft, ids).andExpect(status().isNotFound());
        for (var selection : List.of(List.<UUID>of(), List.of(ids.getFirst(), ids.getFirst()), List.of(UUID.randomUUID())))
            confirmGroup(owner, thread, draft, selection).andExpect(status().is4xxClientError());
        for (var task : value(mvc.perform(bearer(get(API + "/tasks"), owner)))) assertEquals(1, task.path("version").asInt());
        confirmGroup(owner, thread, draft, ids).andExpect(status().isOk()).andExpect(jsonPath("$.tasks.length()").value(2));
        confirmGroup(owner, thread, draft, ids.reversed()).andExpect(status().isOk()).andExpect(jsonPath("$.tasks.length()").value(2));
        confirmGroup(owner, thread, draft, List.of(ids.getFirst())).andExpect(status().is4xxClientError());
        for (var task : value(mvc.perform(bearer(get(API + "/tasks"), owner)))) {
            assertEquals(2, task.path("version").asInt());
            assertEquals("2026-12-19", task.path("dueDate").asText());
            assertEquals("сохранить", task.path("description").asText());
        }
        // The previous lookup is no longer visible after either source version changes.
        var turns = history(owner, thread);
        var saved = turns.get(turns.size() - 1).path("reply");
        assertEquals("CONFIRMED", saved.path("status").asText());
        assertEquals(2, saved.path("tasks").size());
        assertFalse(saved.toString().contains("Требуется подтверждение"));
    }

    @Test void ecowoolPlanUsesRealAgentAndSavesOnlyEditedSelectionOnce() throws Exception {
        var owner = account(); var thread = UUID.randomUUID();
        var events = conversationText(owner, thread, false, ECOWOOL);
        var draft = events.getLast().path("reply").path("proposal");
        assertEquals("CREATE_NOTE", draft.path("action").asText(), events.toString());
        assertFalse(draft.hasNonNull("taskId")); assertFalse(draft.hasNonNull("after"));
        assertEquals("Утепление эковатой", draft.path("note").path("title").asText());
        assertEquals("Бревенчатый дом 9 на 9 с мансардой", draft.path("note").path("text").asText());
        var noteId = UUID.fromString(draft.path("note").path("id").asText());
        assertEquals(3, draft.path("changes").size());
        for (var change : draft.path("changes")) {
            assertEquals("CREATE_TASK", change.path("action").asText());
            assertEquals(noteId.toString(), change.path("after").path("noteId").asText());
        }
        assertEquals(draft, history(owner, thread).get(0).path("reply").path("proposal"));
        noteCount(owner, 0); taskCount(owner, 0);
        // Selection order differs from draft order: titles must follow selected IDs, not draft positions.
        var ids = List.of(draftTask(draft, 2), draftTask(draft, 0));
        var edit = new AgentNoteEdit("Мансарда", "Утеплить только мансарду эковатой", List.of("Найти подрядчика", "Замерить скаты"));
        confirmNote(account(), thread, draft, ids, edit).andExpect(status().isNotFound());
        var reply = value(confirmNote(owner, thread, draft, ids, edit).andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("CONFIRMED")).andExpect(jsonPath("$.note.id").value(noteId.toString()))
                .andExpect(jsonPath("$.note.title").value(edit.title())).andExpect(jsonPath("$.note.text").value(edit.text()))
                .andExpect(jsonPath("$.tasks.length()").value(2)));
        var saved = history(owner, thread).get(0).path("reply");
        assertEquals(reply.path("note"), saved.path("note"));
        assertEquals(reply.path("tasks"), saved.path("tasks"));
        var replay = value(confirmNote(owner, thread, draft, ids, edit).andExpect(status().isOk()));
        assertEquals(reply.path("note"), replay.path("note"));
        assertEquals(reply.path("tasks"), replay.path("tasks"));
        confirmNote(owner, thread, draft, ids, new AgentNoteEdit(edit.title(), "Иной текст", edit.taskTitles()))
                .andExpect(status().isConflict());
        confirmNote(owner, thread, draft, ids.reversed(), edit).andExpect(status().isConflict());
        noteCount(owner, 1); taskCount(owner, 2);
        mvc.perform(bearer(get(note(noteId)), owner)).andExpect(status().isOk()).andExpect(jsonPath("$.version").value(1))
                .andExpect(jsonPath("$.title").value(edit.title())).andExpect(jsonPath("$.text").value(edit.text()));
        for (var task : value(mvc.perform(bearer(get(API + "/tasks"), owner)).andExpect(status().isOk()))) {
            int position = ids.indexOf(UUID.fromString(task.path("id").asText()));
            assertTrue(position >= 0);
            assertEquals(edit.taskTitles().get(position), task.path("title").asText());
            assertEquals(noteId.toString(), task.path("noteId").asText());
            assertEquals(1, task.path("version").asInt());
        }
        clearNoteJobs(owner, 1);
    }

    @Test void noteAllowsEmptyPlanAndDeselectingAllButNeverWritesAfterCancellationOrInReadOnly() throws Exception {
        var owner = account(); var thread = UUID.randomUUID();
        var edit = new AgentNoteEdit("План", "Только заметка", List.of());
        var plan = noteScript(List.of(Map.of("title", "Замеры")));
        assertEquals("error", conversation(owner, thread, true, plan).getLast().path("type").asText());
        assertEquals(0, agentRows(owner));
        var cancelled = staged(turn(owner, thread, plan));
        for (int i = 0; i < 2; i++) decide(owner, thread, cancelled, AgentDecision.CANCEL).andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("CANCELLED"));
        confirmNote(owner, thread, cancelled, List.of(), edit).andExpect(status().isConflict());
        noteCount(owner, 0); taskCount(owner, 0);
        for (var items : List.of(List.of(), List.of(Map.of("title", "Замеры")))) {
            var draft = conversation(owner, thread, false, noteScript(items)).getLast().path("reply").path("proposal");
            assertTrue(draft.path("changes").isArray());
            assertEquals(items.size(), draft.path("changes").size());
            for (int i = 0; i < 2; i++) confirmNote(owner, thread, draft, List.of(), edit).andExpect(status().isOk())
                    .andExpect(jsonPath("$.note.id").value(draft.path("note").path("id").asText()))
                    .andExpect(jsonPath("$.tasks.length()").value(0));
        }
        noteCount(owner, 2); taskCount(owner, 0);
        clearNoteJobs(owner, 2);
    }

    @Test void malformedNoteToolsAndDecisionsNeverWrite() throws Exception {
        var owner = account(); var thread = UUID.randomUUID();
        for (var tasks : List.of(List.of(Map.of("title", " ")), List.of(Map.of("title", "Смета", "done", true)),
                java.util.stream.IntStream.range(0, 11).mapToObj(i -> Map.of("title", "Замеры " + i)).toList()))
            turn(owner, thread, noteScript(tasks)).andExpect(jsonPath("$.status").value("ERROR"));
        for (var args : List.of(Map.of("title", "План", "text", "Дом"),
                Map.of("title", "План", "text", "Дом", "tasks", List.of(), "id", UUID.randomUUID())))
            turn(owner, thread, script("PROPOSAL", call("create_note", args))).andExpect(jsonPath("$.status").value("ERROR"));
        assertEquals(0, agentRows(owner));
        var draft = staged(turn(owner, thread, noteScript(List.of(Map.of("title", "Замеры")))));
        var id = draftTask(draft, 0);
        var edit = new AgentNoteEdit("Дом", "Эковата", List.of("Смета"));
        confirmGroup(owner, thread, draft, List.of(id)).andExpect(status().is4xxClientError());
        confirmNote(owner, thread, draft, null, edit).andExpect(status().is4xxClientError());
        confirmNote(owner, thread, draft, List.of(UUID.randomUUID()), edit).andExpect(status().is4xxClientError());
        confirmNote(owner, thread, draft, List.of(id, id), new AgentNoteEdit("Дом", "Текст", List.of("А", "Б")))
                .andExpect(status().is4xxClientError());
        for (var invalid : List.of(new AgentNoteEdit("Дом", "Текст", List.of()), new AgentNoteEdit("Дом", "Текст", List.of(" ")),
                new AgentNoteEdit(" ", "Текст", List.of("А")), new AgentNoteEdit("Дом", " ", List.of("А"))))
            confirmNote(owner, thread, draft, List.of(id), invalid).andExpect(status().is4xxClientError());
        noteCount(owner, 0); taskCount(owner, 0);
        confirmNote(owner, thread, draft, List.of(id), edit).andExpect(status().isOk());
        noteCount(owner, 1); taskCount(owner, 1);
        clearNoteJobs(owner, 1);
    }

    @Test void collisionOnSecondTaskRollsBackNoteAndFirstTaskAndLeavesProposalPending() throws Exception {
        var owner = account(); var thread = UUID.randomUUID();
        var draft = staged(turn(owner, thread, noteScript(List.of(Map.of("title", "Смета"), Map.of("title", "Замеры")))));
        var first = draftTask(draft, 0); var second = draftTask(draft, 1);
        saveTask(owner, second, UUID.randomUUID(), new TaskWrite(0L, "Существующая", null, null, TaskPriority.NORMAL, false, null))
                .andExpect(status().isOk());
        confirmNote(owner, thread, draft, List.of(first, second), new AgentNoteEdit("Дом", "Эковата", List.of("А", "Б")))
                .andExpect(status().isConflict());
        noteCount(owner, 0); taskCount(owner, 1);
        clearNoteJobs(owner, 0);
        mvc.perform(bearer(get(API + "/tasks"), owner)).andExpect(jsonPath("$[0].id").value(second.toString()))
                .andExpect(jsonPath("$[0].title").value("Существующая")).andExpect(jsonPath("$[0].version").value(1));
        confirmNote(owner, thread, draft, List.of(first), new AgentNoteEdit("Дом", "Эковата", List.of("А")))
                .andExpect(status().isOk());
        noteCount(owner, 1); taskCount(owner, 2);
        clearNoteJobs(owner, 1);
    }

    private void clearNoteJobs(JsonNode owner, int expected) {
        // The worker is disabled; don't leave these jobs for the global jobs.claim() integration test.
        assertEquals(expected, db.update("DELETE FROM note_jobs WHERE owner_id=?", UUID.fromString(owner.path("userId").asText())));
    }

    private Map<String, Object> noteScript(List<?> tasks) throws Exception {
        return script("PROPOSAL", call("create_note", Map.of("title", "План", "text", "Утеплить дом", "tasks", tasks)));
    }

    private UUID draftTask(JsonNode draft, int index) {
        return UUID.fromString(draft.path("changes").get(index).path("taskId").asText());
    }

    private void noteCount(JsonNode owner, int count) {
        assertEquals(count, db.queryForObject("SELECT count(*) FROM notes WHERE owner_id=?", Integer.class,
                UUID.fromString(owner.path("userId").asText())));
    }

    private ResultActions confirmNote(JsonNode owner, UUID thread, JsonNode draft, List<UUID> ids, AgentNoteEdit edit) throws Exception {
        var body = new AgentDecisionRequest(thread, UUID.fromString(draft.path("id").asText()), AgentDecision.CONFIRM, ids, edit);
        return mvc.perform(bearer(request(post(API + "/agent/decision"), body), owner));
    }

    @Test void groupCreationCanExcludeFirstTaskAndCannotBeReplayedWithOtherIds() throws Exception {
        var owner = account(); var thread = UUID.randomUUID();
        var group = script("PROPOSAL", call("batch_tasks", Map.of("action", "create_task", "items",
                List.of(Map.of("title", "Первая"), Map.of("title", "Вторая")))));
        var draft = conversation(owner, thread, false, group).getLast().path("reply").path("proposal");
        taskCount(owner, 0);
        var chosen = UUID.fromString(draft.path("changes").get(1).path("taskId").asText());
        confirmGroup(owner, thread, draft, List.of(chosen)).andExpect(status().isOk())
                .andExpect(jsonPath("$.tasks[0].title").value("Вторая"));
        confirmGroup(owner, thread, draft, List.of(UUID.fromString(draft.path("taskId").asText())))
                .andExpect(status().is4xxClientError());
        var cancelled = staged(turn(owner, thread, group));
        decide(owner, thread, cancelled, AgentDecision.CANCEL).andExpect(status().isOk());
        confirmGroup(owner, thread, cancelled, List.of(UUID.fromString(cancelled.path("taskId").asText())))
                .andExpect(status().isConflict());
        assertEquals("error", conversation(owner, thread, true, group).getLast().path("type").asText());
        taskCount(owner, 1);
    }

    @Test void staleSecondTaskPreventsCompletionOfEitherAndMalformedBatchesNeverStage() throws Exception {
        var owner = account(); var thread = UUID.randomUUID();
        var a = UUID.randomUUID(); var b = UUID.randomUUID();
        for (var id : List.of(a, b)) saveTask(owner, id, UUID.randomUUID(), new TaskWrite(0L, "Тест " + id, null,
                null, TaskPriority.NORMAL, false, null)).andExpect(status().isOk());
        var one = Map.of("taskId", a, "done", true);
        for (var items : List.of(List.of(one), List.of(one, one), List.of(one, Map.of("taskId", b, "bogus", true)),
                List.of(one, Map.of("taskId", UUID.randomUUID(), "done", true))))
            turn(owner, thread, script("PROPOSAL", call("batch_tasks", Map.of("action", "update_task", "items", items))))
                    .andExpect(jsonPath("$.status").value("ERROR"));
        assertEquals(0, agentRows(owner));
        var draft = staged(turn(owner, thread, script("PROPOSAL", call("batch_tasks", Map.of("action", "update_task",
                "items", List.of(one, Map.of("taskId", b, "done", true)))))));
        saveTask(owner, b, UUID.randomUUID(), new TaskWrite(1L, "Изменена", null, null, TaskPriority.NORMAL, false, null))
                .andExpect(status().isOk());
        confirmGroup(owner, thread, draft, List.of(a,b)).andExpect(status().isConflict());
        for (var task : value(mvc.perform(bearer(get(API + "/tasks"), owner)))) assertFalse(task.path("done").asBoolean());
    }

    private ResultActions confirmGroup(JsonNode owner, UUID thread, JsonNode draft, List<UUID> ids) throws Exception {
        var body = new AgentDecisionRequest(thread, UUID.fromString(draft.path("id").asText()), AgentDecision.CONFIRM, ids);
        return mvc.perform(bearer(request(post(API + "/agent/decision"), body), owner));
    }

    @Test void conversationDecisionsRetainHistoryAndReadOnlyRevokesOutstandingDrafts() throws Exception {
        var owner = account(); var other = account(); var thread = UUID.randomUUID();
        var task = UUID.randomUUID();
        saveTask(owner, task, UUID.randomUUID(), new TaskWrite(0L, "Кандидат единого чата", "описание", "2028-04-04",
                TaskPriority.NORMAL, false, null)).andExpect(status().isOk());
        conversation(owner, thread, false, script("CLARIFY", call("list_tasks", Map.of("query", "Кандидат"))));
        var result = conversation(owner, thread, false, Map.of("status", "PROPOSAL", "historySize", 2, "candidate", task,
                "calls", List.of(call("update_task", Map.of("taskId", task, "done", true)))));
        var draft = result.getLast().path("reply").path("proposal");
        assertTrue(draft.has("id"));
        assertFalse(value(mvc.perform(bearer(get(API + "/tasks"), owner))).get(0).path("done").asBoolean());
        decide(other, thread, draft, AgentDecision.CONFIRM).andExpect(status().isNotFound());
        decide(owner, UUID.randomUUID(), draft, AgentDecision.CONFIRM).andExpect(status().isNotFound());
        for (int i = 0; i < 2; i++) decide(owner, thread, draft, AgentDecision.CONFIRM).andExpect(status().isOk())
                .andExpect(jsonPath("$.task.version").value(2)).andExpect(jsonPath("$.task.description").value("описание"));
        var confirmed = history(owner, thread).get(0).path("reply");
        assertEquals("CONFIRMED", confirmed.path("status").asText());
        assertEquals("update_task", confirmed.path("steps").get(0).path("tool").asText());
        assertFalse(confirmed.has("proposal"));
        assertEquals("done", conversation(owner, thread, false, Map.of("historySize", 2, "previousStatus", "CONFIRMED"))
                .getLast().path("type").asText());

        var create = call("create_task", Map.of("title", "Черновик без записи"));
        var proposal = conversation(owner, thread, false, script("PROPOSAL", create)).getLast().path("reply").path("proposal");
        var legacy = staged(turn(owner, thread, script("PROPOSAL", create)));
        var readonly = conversation(owner, thread, true, script("PROPOSAL", create));
        assertEquals(List.of("step", "error"), readonly.stream().map(e -> e.path("type").asText()).toList());
        for (var revoked : List.of(proposal, legacy)) decide(owner, thread, revoked, AgentDecision.CONFIRM)
                .andExpect(status().isConflict());
        assertEquals("CANCELLED", history(owner, thread).get(2).path("reply").path("status").asText());
        assertEquals(3, history(owner, thread).size());
        taskCount(owner, 1);

        var expires = conversation(owner, thread, false, script("PROPOSAL", create)).getLast().path("reply").path("proposal");
        db.update("UPDATE agent_proposals SET expires_at=now()-interval '1 second' WHERE id=?", UUID.fromString(expires.path("id").asText()));
        assertEquals("CANCELLED", history(owner, thread).get(3).path("reply").path("status").asText());
        decide(owner, thread, expires, AgentDecision.CONFIRM).andExpect(status().isConflict());
        taskCount(owner, 1);
    }

    @Test void conversationStopsOnRealDisconnectWithNoDraftOrHistory() throws Exception {
        var owner = account(); var thread = UUID.randomUUID();
        disconnectObserved = new CountDownLatch(1);
        var script = Map.of("disconnect", true, "status", "PROPOSAL", "calls",
                List.of(call("create_task", Map.of("title", "Разорванный поток"))));
        var body = json.writeValueAsBytes(new ConversationRequest(thread, json.writeValueAsString(script), null, null, false));
        int port = Integer.parseInt(context.getEnvironment().getProperty("local.server.port"));
        var url = java.net.URI.create("http://127.0.0.1:" + port + API + "/conversations/stream");
        try (var client = java.net.http.HttpClient.newHttpClient()) {
            var request = java.net.http.HttpRequest.newBuilder(url).header("Content-Type", "application/json")
                    .header("Authorization", "Bearer " + owner.path("accessToken").asText())
                    .POST(java.net.http.HttpRequest.BodyPublishers.ofByteArray(body)).build();
            var response = client.send(request, java.net.http.HttpResponse.BodyHandlers.ofInputStream());
            assertEquals(200, response.statusCode());
            try (var reader = new java.io.BufferedReader(new java.io.InputStreamReader(response.body(), java.nio.charset.StandardCharsets.UTF_8))) {
                assertTrue(reader.lines().anyMatch("event:step"::equals));
                mvc.perform(bearer(request(post(API + "/conversations/stream"),
                        new ConversationRequest(thread, "повтор", null, null, false)), owner)).andExpect(status().isConflict());
            }
            assertTrue(disconnectObserved.await(7, TimeUnit.SECONDS), "SSE disconnect did not interrupt the model");
        }
        assertTrue(history(owner, thread).isEmpty());
        assertEquals(0, agentRows(owner));
        taskCount(owner, 0);
    }

    @Test void synapseMapUsesCurrentOwnerChunksAndRealCosineWithoutExposingPassages() throws Exception {
        var path = API + "/synapse/map";
        mvc.perform(get(path)).andExpect(status().isUnauthorized());
        var owner = account(); var other = account();
        var empty = value(mvc.perform(bearer(get(path), owner)).andExpect(status().isOk())
                .andExpect(header().string("Cache-Control", "no-store")));
        assertEquals(parse("{\"notes\":[],\"chunks\":[],\"links\":[],\"truncated\":false}"), empty);

        var a = synapseSeed(owner, 1, "A".repeat(200), "Не передавать мой фрагмент", false, false, false);
        var b = synapseSeed(owner, 2, null, "Вторая заметка", false, false, false);
        var lexical = synapseSeed(owner, 3, "Лексика", "Третья заметка", false, false, false);
        var archived = synapseSeed(owner, 4, "Архив", SYNAPSE_TERM, false, true, false);
        var hidden = synapseSeed(owner, 5, "Скрытая", SYNAPSE_TERM, true, false, false);
        var deleted = synapseSeed(owner, 6, "Удалённая", SYNAPSE_TERM, false, false, true);
        var stale = synapseSeed(owner, 7, "Старая", SYNAPSE_TERM, false, false, false);
        var blank = synapseSeed(owner, 8, "Пустая", "Нет чанка", false, false, false);
        var foreign = synapseSeed(other, 1, "Чужая", SYNAPSE_TERM, false, false, false);
        var vector = synapseVector(1, 0);
        synapseChunk(owner, a, 1, 7, "Не передавать мой фрагмент", vector);
        synapseChunk(owner, b, 1, 0, "Вторая заметка", synapseVector(0.8, 0.6));
        synapseChunk(owner, lexical, 1, 0, "Третья заметка", null);
        for (var id : List.of(archived, hidden, deleted, stale)) synapseChunk(owner, id, 1, 0, SYNAPSE_TERM, vector);
        synapseChunk(owner, blank, 1, 0, " \t\n", vector);
        synapseChunk(other, foreign, 1, 0, SYNAPSE_TERM, vector);
        db.update("UPDATE notes SET version=2 WHERE id=?", stale);

        var map = value(mvc.perform(bearer(get(path).param("ownerId", other.path("userId").asText()), owner))
                .andExpect(status().isOk()));
        assertEquals(map, value(mvc.perform(bearer(get(path), owner)).andExpect(status().isOk())));
        assertEquals(List.of(lexical, b, a).stream().map(UUID::toString).toList(),
                map.path("notes").valueStream().map(n -> n.path("noteId").asText()).toList());
        assertEquals(160, map.path("notes").get(2).path("title").asText().length());
        assertEquals(3, map.path("chunks").size());
        assertTrue(map.path("chunks").valueStream().anyMatch(c -> c.path("ordinal").asInt() == 7));
        var links = map.path("links").valueStream().filter(l -> l.path("kind").asText().equals("semantic")).toList();
        assertEquals(1, links.size());
        assertEquals(0.8, links.getFirst().path("weight").asDouble(), 0.00001);
        assertFalse(map.path("truncated").asBoolean());
        assertFalse(map.toString().contains("Не передавать мой фрагмент"));
        assertFalse(map.toString().matches("(?s).*(embedding|ownerId|passage).*"));
        assertFalse(map.toString().contains(foreign.toString()));
    }

    @Test void synapseCapsNotesChunksAndEdgesIndependently() throws Exception {
        var owner = account(); var ownerId = UUID.fromString(owner.path("userId").asText());
        String vector = synapseVector(1, 0);
        for (int i = 1; i <= 50; i++) {
            var note = synapseSeed(owner, i, "Учебная", "Текст", false, false, false);
            db.update("""
                    INSERT INTO brain_chunks(owner_id,note_id,version,ordinal,passage,embedding)
                    SELECT ?,?,1,n,'Текст',?::vector FROM generate_series(0,4) n
                    """, ownerId, note, vector);
        }
        var map = value(mvc.perform(bearer(get(API + "/synapse/map"), owner)).andExpect(status().isOk()));
        assertEquals(48, map.path("notes").size());
        assertEquals(192, map.path("chunks").size());
        assertEquals(192, map.path("links").valueStream().filter(l -> l.path("kind").asText().equals("contains")).count());
        assertEquals(96, map.path("links").valueStream().filter(l -> l.path("kind").asText().equals("semantic")).count());
        assertTrue(map.path("truncated").asBoolean());
    }

    @Test void synapseTraceOptInPinsExactRetrievedChunkWithoutPersistenceOrEmptyFabrication() throws Exception {
        var owner = account(); var other = account(); var thread = UUID.randomUUID();
        var id = synapseSeed(owner, 1, "Synapse", "Цитата " + SYNAPSE_TERM, false, false, false);
        synapseChunk(owner, id, 1, 0, "Другая часть", null);
        synapseChunk(owner, id, 1, 7, "Цитата " + SYNAPSE_TERM, null);
        for (var session : List.of(owner, other)) {
            var hidden = synapseSeed(session, 2, "Не раскрывать", SYNAPSE_TERM, session == owner, false, false);
            synapseChunk(session, hidden, 1, 9, SYNAPSE_TERM, null);
        }
        var archive = synapseSeed(owner, 3, "Архив", SYNAPSE_TERM, false, true, false);
        synapseChunk(owner, archive, 1, 4, SYNAPSE_TERM, null);
        var expected = parse(json.writeValueAsString(new ChunkRef(id, 1L, 7)));
        var events = conversationText(owner, thread, true, SYNAPSE, "1", null);
        assertEquals(List.of("step", "rag", "rag", "source", "delta", "done"),
                events.stream().map(e -> e.path("type").asText()).toList());
        assertEquals("retrieve", events.get(1).path("stage").asText());
        assertEquals("context", events.get(2).path("stage").asText());
        assertEquals(expected, events.get(1).path("chunks").get(0));
        assertEquals(expected, events.get(3).path("chunk"));
        assertEquals(expected, events.get(2).path("chunks").get(0));
        assertEquals(1, events.get(1).path("chunks").size());
        assertEquals(1, events.get(2).path("chunks").size());
        assertEquals("Цитата " + SYNAPSE_TERM, events.get(3).path("citation").path("quote").asText());
        assertFalse(history(owner, thread).toString().contains("ordinal"));
        assertFalse(events.getLast().toString().contains("ordinal"));

        var ordinary = conversationText(owner, UUID.randomUUID(), true, SYNAPSE);
        assertEquals(List.of("step", "source", "delta", "done"), ordinary.stream().map(e -> e.path("type").asText()).toList());
        assertFalse(ordinary.get(1).has("chunk"));
        assertEquals(events.get(3).path("citation"), ordinary.get(1).path("citation"));
        var filtered = conversationText(owner, UUID.randomUUID(), true, SYNAPSE, "1", new Filters(null, "unknown", null, null, null, null));
        assertEquals(List.of("step", "delta", "done"), filtered.stream().map(e -> e.path("type").asText()).toList());
        var archived = conversationText(owner, UUID.randomUUID(), true, SYNAPSE, "1", new Filters(null, null, null, true, null, null));
        assertEquals(archive.toString(), archived.get(1).path("chunks").get(0).path("noteId").asText());
        assertEquals(4, archived.get(2).path("chunks").get(0).path("ordinal").asInt());

        var failedThread = UUID.randomUUID();
        var failed = conversationText(owner, failedThread, true, SYNAPSE_REJECT, "1", null);
        assertEquals(List.of("step", "rag", "error"), failed.stream().map(e -> e.path("type").asText()).toList());
        assertEquals("retrieve", failed.get(1).path("stage").asText());
        assertTrue(history(owner, failedThread).isEmpty());
    }

    private UUID synapseSeed(JsonNode owner, int cursor, String title, String text, boolean hidden, boolean archived, boolean deleted) {
        var id = UUID.randomUUID();
        db.update("""
                INSERT INTO notes(id,owner_id,version,cursor,text,title,private_note,archived,deleted,favorite,status,created_at,updated_at)
                VALUES(?,?,1,?,?,?,?,?,?,false,'READY',now(),now())
                """, id, UUID.fromString(owner.path("userId").asText()), cursor, text, title, hidden, archived, deleted);
        return id;
    }

    private void synapseChunk(JsonNode owner, UUID id, long version, int ordinal, String passage, String vector) {
        db.update("INSERT INTO brain_chunks(owner_id,note_id,version,ordinal,passage,embedding) VALUES(?,?,?,?,?,?::vector)",
                UUID.fromString(owner.path("userId").asText()), id, version, ordinal, passage, vector);
    }

    private static String synapseVector(double a, double b) { return "[" + a + "," + b + ",0".repeat(1022) + "]"; }

    private List<JsonNode> conversation(JsonNode owner, UUID thread, boolean readOnly, Object script) throws Exception {
        return conversationText(owner, thread, readOnly, json.writeValueAsString(script));
    }

    private List<JsonNode> conversationText(JsonNode owner, UUID thread, boolean readOnly, String question) throws Exception {
        return conversationText(owner, thread, readOnly, question, null, null);
    }

    private List<JsonNode> conversationText(JsonNode owner, UUID thread, boolean readOnly, String question, String trace, Filters filters) throws Exception {
        var body = new ConversationRequest(thread, question, filters, null, readOnly);
        var request = bearer(request(post(API + "/conversations/stream"), body), owner);
        if (trace != null) request.header("X-Synapse-Trace", trace);
        var pending = mvc.perform(request)
                .andExpect(org.springframework.test.web.servlet.result.MockMvcResultMatchers.request().asyncStarted()).andReturn();
        var response = mvc.perform(asyncDispatch(pending)).andExpect(status().isOk()).andReturn().getResponse();
        assertEquals("text/event-stream", response.getContentType());
        var events = new ArrayList<JsonNode>();
        for (var line : response.getContentAsString(java.nio.charset.StandardCharsets.UTF_8).split("\n")) {
            if (line.startsWith("data:")) events.add(parse(line.substring(5)));
        }
        return events;
    }

    private JsonNode history(JsonNode owner, UUID thread) throws Exception {
        return value(mvc.perform(bearer(get(API + "/conversations/" + thread), owner)).andExpect(status().isOk()));
    }

    private long agentRows(JsonNode session) {
        return db.queryForObject("SELECT count(*) FROM agent_proposals WHERE owner_id=?", Long.class,
                UUID.fromString(session.path("userId").asText()));
    }

    private void taskCount(JsonNode session, int count) throws Exception {
        mvc.perform(bearer(get(API + "/tasks"), session)).andExpect(status().isOk()).andExpect(jsonPath("$.length()").value(count));
    }

    private ResultActions turn(JsonNode owner, UUID thread, Object script) throws Exception {
        return agentQuestion(owner, thread, json.writeValueAsString(script));
    }

    private ResultActions agentQuestion(JsonNode owner, UUID thread, String question) throws Exception {
        return mvc.perform(bearer(request(post(API + "/agent/turn"), new AgentRequest(thread, question, null, null)), owner));
    }

    private JsonNode staged(ResultActions result) throws Exception {
        return value(result.andExpect(status().isOk()).andExpect(jsonPath("$.status").value("PROPOSAL"))
                .andExpect(jsonPath("$.proposal.expiresAt").exists()).andExpect(jsonPath("$.task").doesNotExist())).path("proposal");
    }

    private JsonNode toolResult(ResultActions result) throws Exception {
        return json.readTree(value(result.andExpect(status().isOk()).andExpect(jsonPath("$.status").value("ANSWER"))).path("text").asText());
    }

    private ResultActions decide(JsonNode owner, UUID thread, JsonNode proposal, AgentDecision decision) throws Exception {
        var body = new AgentDecisionRequest(thread, UUID.fromString(proposal.path("id").asText()), decision);
        return mvc.perform(bearer(request(post(API + "/agent/decision"), body), owner));
    }

    private Map<String, String> call(String name, Object args) throws Exception {
        return Map.of("tool", name, "args", json.writeValueAsString(args));
    }

    private Map<String, Object> script(String response, Map<?, ?>... calls) {
        return Map.of("status", response, "calls", List.of(calls));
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
