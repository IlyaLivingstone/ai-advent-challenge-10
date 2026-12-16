package brain.ai;

import static org.assertj.core.api.Assertions.*;

import com.sun.net.httpserver.HttpServer;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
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

    @BeforeEach void start() throws Exception {
        workers = Executors.newCachedThreadPool();
        server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.setExecutor(workers);
        server.start();
        provider = new DeepSeek("not-a-real-key", "http://127.0.0.1:" + server.getAddress().getPort());
    }

    @AfterEach void stop() { server.stop(0); workers.shutdownNow(); }

    @Test void sendStructuredEnrichmentAndMapProviderErrors() {
        var received = new AtomicReference<String>();
        var fail = new AtomicBoolean();
        server.createContext("/chat/completions", exchange -> {
            received.set(new String(exchange.getRequestBody().readAllBytes(), StandardCharsets.UTF_8));
            String result = fail.get() ? "sensitive marker from provider that must not bubble up" : option("message", "{}", "stop");
            var bytes = result.getBytes(StandardCharsets.UTF_8);
            exchange.getResponseHeaders().set("Content-Type", "application/json");
            exchange.sendResponseHeaders(fail.get() ? 500 : 200, bytes.length);
            try (var body = exchange.getResponseBody()) { body.write(bytes); }
        });
        assertThat(provider.enrich("synthetic note")).isEqualTo("{}");
        var sent = AiAnswers.object(received.get());
        assertThat(sent.path("stream").asBoolean()).isFalse();
        assertThat(sent.path("messages").get(0).path("content").asText()).contains("JSON");
        assertThat(sent.path("messages").get(1).path("content").asText()).contains("synthetic note");
        fail.set(true);
        assertThatThrownBy(() -> provider.enrich("synthetic note")).isInstanceOf(AiFailure.class)
                .hasMessage("Облачный ИИ временно недоступен").hasNoCause();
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
        } finally { releaseHandler.countDown(); }
    }

    @Test void concatenateProviderSseFragments() {
        server.createContext("/chat/completions", exchange -> {
            exchange.getRequestBody().readAllBytes();
            var stream = "data: " + option("delta", "{\"segments\":", "") + "\n\n"
                    + "data: " + option("delta", "[]}", "stop") + "\n\ndata: [DONE]\n\n";
            var bytes = stream.getBytes(StandardCharsets.UTF_8);
            exchange.getResponseHeaders().set("Content-Type", "text/event-stream");
            exchange.sendResponseHeaders(200, bytes.length);
            try (var body = exchange.getResponseBody()) { body.write(bytes); }
        });
        assertThat(provider.answer("question", sample(), () -> false)).isEqualTo("{\"segments\":[]}");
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
