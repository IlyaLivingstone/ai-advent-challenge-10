package brain.ai;

import static org.junit.jupiter.api.Assertions.*;

import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
import java.io.IOException;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

final class LlmTransportTest {
    private static final String VALID = """
            {"choices":[{"index":0,"message":{"role":"assistant","content":"answer"},"finish_reason":"stop"}],
             "usage":{"prompt_tokens":8,"completion_tokens":2,"prompt_cache_hit_tokens":0}}
            """;
    private final AtomicInteger hits = new AtomicInteger(), acquired = new AtomicInteger(), settled = new AtomicInteger();
    private final List<LlmTelemetry.Attempt> attempts = new ArrayList<>();
    private HttpServer server;

    @BeforeEach void open() throws IOException {
        server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.start();
    }

    @AfterEach void close() { server.stop(0); }

    @Test void transientAttemptWaitsThenReservesAgainUnderSameCall() {
        server.createContext("/chat/completions", x -> {
            if (hits.getAndIncrement() == 0) reply(x, 503, "");
            else reply(x, 200, VALID);
        });
        assertEquals("answer", request(client(1500), null, true).message().path("content").asText());
        assertEquals(2, hits.get());
        assertEquals(2, acquired.get());
        assertEquals(2, settled.get());
        assertEquals(attempts.get(0).callId(), attempts.get(1).callId());
        assertEquals(1, attempts.get(1).retryCount());
        assertTrue(Duration.between(attempts.get(0).finishedAt(), attempts.get(1).startedAt()).toMillis() >= 30);
    }

    @Test void doesNotRetryWhenServerBackoffCannotFitDeadline() {
        server.createContext("/chat/completions", x -> {
            hits.incrementAndGet();
            x.getResponseHeaders().set("Retry-After", "30");
            reply(x, 429, "");
        });
        var denied = assertThrows(LlmRejection.class, () -> request(client(1500), null, true));
        assertEquals(LlmRejection.Reason.llm_unavailable, denied.reason());
        assertEquals(30, denied.retryAfterSeconds());
        assertEquals(1, acquired.get());
        assertEquals(1, hits.get());
    }

    @Test void nonRetryableProviderFailureAndToolTurnNeverReplay() {
        server.createContext("/chat/completions", x -> reply(x, hits.getAndIncrement() == 0 ? 400 : 503, ""));
        assertThrows(LlmRejection.class, () -> request(client(1500), null, true));
        assertThrows(LlmRejection.class, () -> request(client(1500), null, false));
        assertEquals(2, hits.get());
        assertTrue(attempts.stream().allMatch(a -> a.retryCount() == 0));
    }

    @Test void timeoutAfterDeltaDoesNotReplayStream() {
        server.createContext("/chat/completions", x -> {
            hits.incrementAndGet();
            x.getResponseHeaders().set("Content-Type", "text/event-stream");
            x.sendResponseHeaders(200, 0);
            try (x) {
                x.getResponseBody().write(("data: {\"choices\":[{\"index\":0,\"delta\":{\"content\":\"only once\"},"
                        + "\"finish_reason\":null}]}\n\n").getBytes(StandardCharsets.UTF_8));
                x.getResponseBody().flush();
                Thread.sleep(1200);
            } catch (InterruptedException stopped) { Thread.currentThread().interrupt(); }
        });
        var output = new ArrayList<String>();
        var denial = assertThrows(LlmRejection.class, () -> request(client(550), output::add, true));
        assertEquals(LlmRejection.Reason.llm_timeout, denial.reason());
        assertEquals(List.of("only once"), output);
        assertEquals(1, hits.get());
        assertEquals(1, settled.get());
    }

    private AgentCompletions client(long timeoutMs) {
        var gate = new LlmAdmission() {
            @Override public Lease acquire(String model, int in, int out, long deadline, java.util.function.BooleanSupplier cancelled) {
                acquired.incrementAndGet();
                return (submitted, usage) -> { assertTrue(submitted); settled.incrementAndGet(); };
            }
            @Override public int maxAttempts() { return 2; }
            @Override public long retryBaseNanos() { return TimeUnit.MILLISECONDS.toNanos(40); }
            @Override public long attemptTimeoutNanos() { return TimeUnit.MILLISECONDS.toNanos(timeoutMs); }
            @Override public long callTimeoutNanos() { return TimeUnit.SECONDS.toNanos(3); }
        };
        return new AgentCompletions("local-test-key", "http://127.0.0.1:" + server.getAddress().getPort(), "test",
                new LlmTelemetry.Sink() { @Override public void attempt(LlmTelemetry.Attempt event) { attempts.add(event); } }, gate);
    }

    private static AgentCompletions.Reply request(AgentCompletions client, java.util.function.Consumer<String> content,
                                                   boolean allowRetry) {
        return client.complete(List.of(Map.of("role", "user", "content", "synthetic")), List.of(),
                System.nanoTime() + TimeUnit.SECONDS.toNanos(4), () -> false, content,
                new LlmTelemetry.Call(LlmTelemetry.Operation.agent_chat), 0, allowRetry);
    }

    private static void reply(HttpExchange exchange, int status, String body) throws IOException {
        try (exchange) {
            exchange.getRequestBody().readAllBytes();
            var bytes = body.getBytes(StandardCharsets.UTF_8);
            exchange.getResponseHeaders().set("Content-Type", "application/json");
            exchange.sendResponseHeaders(status, bytes.length == 0 ? -1 : bytes.length);
            if (bytes.length > 0) exchange.getResponseBody().write(bytes);
        }
    }
}
