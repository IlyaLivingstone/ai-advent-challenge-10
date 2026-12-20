package brain.ai;

import static org.assertj.core.api.Assertions.*;

import com.sun.net.httpserver.HttpServer;
import java.math.BigDecimal;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

class DeepSeekTest {
    private ExecutorService workers;
    private HttpServer server;
    private DeepSeek provider;
    private final List<LlmTelemetry.Attempt> attempts = new CopyOnWriteArrayList<>();
    private final LlmTelemetry.Sink telemetry = new LlmTelemetry.Sink() {
        @Override public void attempt(LlmTelemetry.Attempt event) { attempts.add(event); }
    };

    @BeforeEach void start() throws Exception {
        workers = Executors.newCachedThreadPool();
        server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.setExecutor(workers);
        server.start();
        provider = new DeepSeek("not-a-real-key", base(), "deepseek-chat", telemetry);
    }

    private String base() { return "http://127.0.0.1:" + server.getAddress().getPort(); }

    @AfterEach void stop() { server.stop(0); workers.shutdownNow(); }

    @Test void sendStructuredEnrichmentAndMapProviderErrors() {
        var received = new AtomicReference<String>();
        var fail = new AtomicBoolean();
        server.createContext("/chat/completions", exchange -> {
            received.set(new String(exchange.getRequestBody().readAllBytes(), StandardCharsets.UTF_8));
            String result = fail.get() ? "sensitive marker from provider that must not bubble up" :
                    withUsage(option("message", "{}", "stop"), "{\"prompt_tokens\":10,\"completion_tokens\":2,\"prompt_cache_hit_tokens\":0,\"prompt_cache_miss_tokens\":10}");
            var bytes = result.getBytes(StandardCharsets.UTF_8);
            exchange.getResponseHeaders().set("Content-Type", "application/json");
            exchange.sendResponseHeaders(fail.get() ? 500 : 200, bytes.length);
            try (var body = exchange.getResponseBody()) { body.write(bytes); }
        });
        assertThat(provider.enrich("synthetic note")).isEqualTo("{}");
        var sent = AiAnswers.object(received.get());
        assertThat(sent.path("stream").asBoolean()).isFalse();
        assertThat(attempts).hasSize(1);
        assertThat(sent.path("messages").get(0).path("content").asText())
                .contains("JSON", "\"associations\"", "\"alternativeQueries\"", "\"contextTerms\"", "НЕ факты");
        assertThat(sent.path("messages").get(1).path("content").asText()).contains("synthetic note");
        fail.set(true);
        assertThatThrownBy(() -> provider.enrich("synthetic note")).isInstanceOf(AiFailure.class)
                .hasMessage("Облачный ИИ временно недоступен").hasNoCause();
        var first = attempts.getFirst();
        assertThat(first.turnId()).isNull();
        assertThat(first.operation()).isEqualTo("note_enrich");
        assertThat(first.status()).isEqualTo(LlmTelemetry.Status.success);
        assertThat(first.usage()).isEqualTo(new LlmTelemetry.Usage(10L, 2L, 0L, 10L));
        assertThat(first.usage().cost(new BigDecimal("0.10"), new BigDecimal("0.25"), new BigDecimal("0.50")))
                .isEqualByComparingTo("0.0000035");
        assertThat(attempts.getLast().errorType()).isEqualTo(LlmTelemetry.Error.http_5xx);
        assertThat(attempts.getLast().httpStatus()).isEqualTo(500);
        assertThat(attempts.getLast().usage()).isEqualTo(LlmTelemetry.Usage.UNKNOWN);
    }

    @Test void streamIsCancelledEvenIfProviderIsSilent() throws Exception {
        var received = new CountDownLatch(1);
        var releaseHandler = new CountDownLatch(1);
        server.createContext("/chat/completions", exchange -> {
            exchange.getRequestBody().readAllBytes();
            exchange.getResponseHeaders().set("Content-Type", "text/event-stream");
            exchange.sendResponseHeaders(200, 0);
            received.countDown();
            try { releaseHandler.await(10, TimeUnit.SECONDS); }
            catch (InterruptedException e) { Thread.currentThread().interrupt(); }
            finally { exchange.close(); }
        });
        var cancelled = new AtomicBoolean();
        var job = workers.submit(() -> provider.answer("question", sample(), cancelled::get));
        try {
            assertThat(received.await(5, TimeUnit.SECONDS)).isTrue();
            cancelled.set(true);
            assertThat(job.get(2, TimeUnit.SECONDS)).isEmpty();
            assertThat(attempts).singleElement().satisfies(event -> {
                assertThat(event.status()).isEqualTo(LlmTelemetry.Status.cancelled);
                assertThat(event.errorType()).isNull();
            });
        } finally { releaseHandler.countDown(); }
    }

    @Test void concatenateProviderSseFragments() {
        server.createContext("/chat/completions", exchange -> {
            var request = AiAnswers.object(new String(exchange.getRequestBody().readAllBytes(), StandardCharsets.UTF_8));
            assertThat(request.at("/stream_options/include_usage").asBoolean()).isTrue();
            var stream = "data: " + option("delta", "{\"segments\":", "") + "\n\n"
                    + "data: " + option("delta", "[]}", "stop") + "\n\n"
                    + "data: {\"choices\":[],\"usage\":{\"prompt_tokens\":42,\"completion_tokens\":0,\"prompt_tokens_details\":{\"cached_tokens\":7}}}\n\n"
                    + "data: [DONE]\n\n";
            var bytes = stream.getBytes(StandardCharsets.UTF_8);
            exchange.getResponseHeaders().set("Content-Type", "text/event-stream");
            exchange.sendResponseHeaders(200, bytes.length);
            try (var body = exchange.getResponseBody()) { body.write(bytes); }
        });
        assertThat(LlmTelemetry.inNewTurn(() -> provider.answer("question", sample(), () -> false))).isEqualTo("{\"segments\":[]}");
        assertThat(attempts).singleElement().satisfies(event -> {
            assertThat(event.turnId()).isNotNull();
            assertThat(event.operation()).isEqualTo("rag_answer");
            assertThat(event.usage()).isEqualTo(new LlmTelemetry.Usage(42L, 0L, 7L, 35L));
        });
    }

    @Test void recordsOnlyStartedRequestsAndDistinguishesErrorsWithoutLeakingProviderContent() {
        var code = new java.util.concurrent.atomic.AtomicInteger(429);
        server.createContext("/chat/completions", exchange -> {
            try (exchange) {
                exchange.getRequestBody().readAllBytes();
                byte[] bytes = "{\"sensitive\":\"marker\"}".getBytes(StandardCharsets.UTF_8);
                exchange.sendResponseHeaders(code.get(), bytes.length);
                exchange.getResponseBody().write(bytes);
            }
        });
        assertThat(provider.answer("question", sample(), () -> true)).isEmpty();
        var absent = new DeepSeek("", base(), "deepseek-chat", telemetry);
        assertThatThrownBy(() -> absent.enrich("note")).isInstanceOf(AiFailure.class);
        assertThat(attempts).isEmpty();
        assertThatThrownBy(() -> provider.enrich("note")).hasMessage("Облачный ИИ временно недоступен").hasNoCause();
        code.set(200);
        assertThatThrownBy(() -> provider.enrich("note")).hasMessage("Облачный ИИ временно недоступен").hasNoCause();
        assertThat(attempts).extracting(LlmTelemetry.Attempt::errorType)
                .containsExactly(LlmTelemetry.Error.http_429, LlmTelemetry.Error.invalid_response);
    }

    @Test void ragAcceptsBufferedCompatibleResponseWithoutManufacturingUsage() {
        server.createContext("/chat/completions", exchange -> {
            try (exchange) {
                var request = AiAnswers.object(new String(exchange.getRequestBody().readAllBytes(), StandardCharsets.UTF_8));
                assertThat(request.path("stream").asBoolean()).isTrue();
                byte[] bytes = option("message", "{\"segments\":[]}", "stop").getBytes(StandardCharsets.UTF_8);
                exchange.getResponseHeaders().set("Content-Type", "application/json;charset=UTF-8");
                exchange.sendResponseHeaders(200, bytes.length);
                exchange.getResponseBody().write(bytes);
            }
        });
        assertThat(provider.answer("question", sample(), () -> false)).isEqualTo("{\"segments\":[]}");
        assertThat(attempts).singleElement().satisfies(event -> {
            assertThat(event.status()).isEqualTo(LlmTelemetry.Status.success);
            assertThat(event.usage()).isEqualTo(LlmTelemetry.Usage.UNKNOWN);
        });
    }

    @Test void simpleRouteReportsTheExactWireModelAndNeverHandlesWritesOrComplexQuestions() {
        var wireModels = new CopyOnWriteArrayList<String>();
        server.createContext("/chat/completions", exchange -> {
            try (exchange) {
                var request = AiAnswers.object(new String(exchange.getRequestBody().readAllBytes(), StandardCharsets.UTF_8));
                wireModels.add(request.path("model").asText());
                assertThat(request.has("tools")).isFalse();
                String json = request.path("stream").asBoolean() ? "{\"segments\":[]}" : "{}";
                byte[] bytes = option("message", json, "stop").getBytes(StandardCharsets.UTF_8);
                exchange.getResponseHeaders().set("Content-Type", "application/json");
                exchange.sendResponseHeaders(200, bytes.length);
                exchange.getResponseBody().write(bytes);
            }
        });
        var routed = new DeepSeek(new AgentCompletions("key", base(), "deepseek-chat", telemetry), "deepseek-chat",
                new AgentCompletions("key", base(), "mock-simple", telemetry), "mock-simple", telemetry);
        String simple = "Когда встреча?";
        assertThat(routed.answerVariant(simple, 1).model()).isEqualTo("mock-simple");
        assertThat(routed.answerVariant(simple, 3).model()).isEqualTo("deepseek-chat");
        assertThat(routed.answerVariant("Когда встреча и где документы?", 1).model()).isEqualTo("deepseek-chat");
        assertThat(routed.answerVariant("Сравни две встречи?", 1).model()).isEqualTo("deepseek-chat");
        assertThat(routed.answer(simple, sample(), () -> false)).isEqualTo("{\"segments\":[]}");
        assertThat(routed.answer("Когда встреча и где документы?", sample(), () -> false)).isEqualTo("{\"segments\":[]}");
        assertThat(routed.enrich("Стенд")).isEqualTo("{}");
        assertThat(provider.answer(simple, sample(), () -> false)).isEqualTo("{\"segments\":[]}");
        assertThat(wireModels).containsExactly("mock-simple", "deepseek-chat", "deepseek-chat", "deepseek-chat");
        assertThat(attempts).extracting(LlmTelemetry.Attempt::model).containsExactlyElementsOf(wireModels);
    }

    @Test void ragRejectsToolCallsEvenWhenProviderAlsoSendsContent() {
        server.createContext("/chat/completions", exchange -> {
            try (exchange) {
                exchange.getRequestBody().readAllBytes();
                byte[] bytes = """
                        {"choices":[{"message":{"role":"assistant","content":"{\\"segments\\":[]}",
                        "tool_calls":[{"id":"spoof","type":"function","function":{"name":"create_task","arguments":"{}"}}]},
                        "finish_reason":"tool_calls"}]}
                        """.getBytes(StandardCharsets.UTF_8);
                exchange.getResponseHeaders().set("Content-Type", "application/json");
                exchange.sendResponseHeaders(200, bytes.length);
                exchange.getResponseBody().write(bytes);
            }
        });
        assertThatThrownBy(() -> provider.answer("Когда встреча?", sample(), () -> false)).isInstanceOf(AiFailure.class);
        assertThat(attempts).hasSize(1);
    }

    @Test void pendingHeadersTimeoutIsNotCancellation() {
        var release = new CountDownLatch(1);
        server.createContext("/chat/completions", exchange -> {
            try (exchange) { release.await(3, TimeUnit.SECONDS); }
            catch (InterruptedException stopped) { Thread.currentThread().interrupt(); }
        });
        try {
            var client = new AgentCompletions("key", base(), "deepseek-chat", telemetry);
            assertThatThrownBy(() -> client.complete(List.of(), List.of(), System.nanoTime() + Duration.ofSeconds(1).toNanos()))
                    .isInstanceOf(AiFailure.class);
            assertThat(attempts).singleElement().satisfies(event -> {
                assertThat(event.errorType()).isEqualTo(LlmTelemetry.Error.timeout);
                assertThat(event.status()).isEqualTo(LlmTelemetry.Status.error);
                assertThat(event.durationMs()).isPositive();
            });
        } finally { release.countDown(); }
    }

    @Test void missingAndContradictoryUsageNeverBecomeFreeRequests() {
        var missing = LlmTelemetry.Usage.parse(AiAnswers.object("{\"prompt_tokens\":20,\"completion_tokens\":0}"));
        assertThat(missing.cost(BigDecimal.ONE, BigDecimal.ONE, BigDecimal.ONE)).isNull();
        var inconsistent = LlmTelemetry.Usage.parse(AiAnswers.object("""
                {"prompt_tokens":20,"completion_tokens":0,"prompt_cache_hit_tokens":30,"prompt_cache_miss_tokens":0}
                """));
        assertThat(inconsistent).isEqualTo(new LlmTelemetry.Usage(20L, 0L, null, null));
    }

    private static String withUsage(String response, String usage) {
        return response.substring(0, response.length() - 1) + ",\"usage\":" + usage + "}";
    }

    private static List<KnowledgeStore.Passage> sample() {
        return List.of(new KnowledgeStore.Passage(UUID.randomUUID(), 1, "title", "public sample", 0.02));
    }

    private static String option(String message, String content, String finish) {
        var choice = new java.util.HashMap<String, Object>();
        choice.put("index", 0);
        if (!finish.isEmpty()) choice.put("finish_reason", finish);
        choice.put(message, Map.of("role", "assistant", "content", content));
        return AiAnswers.json(Map.of("id", "synthetic", "object", "chat.completion", "created", 1,
                "model", "deepseek-chat", "choices", List.of(choice)));
    }
}
