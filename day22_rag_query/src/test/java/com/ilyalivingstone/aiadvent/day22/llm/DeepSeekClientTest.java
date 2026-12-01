package com.ilyalivingstone.aiadvent.day22.llm;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.ilyalivingstone.aiadvent.day22.retrieval.SearchHit;
import org.junit.jupiter.api.Test;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.PrintStream;
import java.net.URI;
import java.net.http.HttpTimeoutException;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

class DeepSeekClientTest {

    private static final ObjectMapper MAPPER = new ObjectMapper();
    private static final String SECRET = "sk-super-secret-value";

    @Test
    void sendsTheDocumentedRequestAndParsesTheAnswer() throws Exception {
        ScriptedTransport transport = new ScriptedTransport(List.of(
                ok("Ответ: 14 дней [2], затем [1] и снова [2].", "stop")));
        RecordingSleeper sleeper = new RecordingSleeper();
        DeepSeekClient client = new DeepSeekClient(settings(), transport, sleeper);
        LlmRequest request = request();

        LlmResponse response = client.complete(request);

        assertEquals(1, transport.calls.size());
        Call call = transport.calls.get(0);
        assertEquals(URI.create("https://api.test/v1/chat/completions"), call.endpoint());
        assertEquals("Bearer " + SECRET, call.headers().get("Authorization"));
        assertEquals(Duration.ofSeconds(9), call.timeout());
        JsonNode body = MAPPER.readTree(call.body());
        assertEquals("deepseek-chat", body.path("model").asText());
        assertEquals(0.0, body.path("temperature").asDouble());
        assertEquals(1024, body.path("max_tokens").asInt());
        assertFalse(body.path("stream").asBoolean(true));
        assertEquals(2, body.path("messages").size());
        assertEquals("system", body.path("messages").get(0).path("role").asText());
        assertEquals(request.systemPrompt(), body.path("messages").get(0).path("content").asText());
        assertEquals("user", body.path("messages").get(1).path("role").asText());
        assertEquals(request.userPrompt(), body.path("messages").get(1).path("content").asText());

        assertEquals("Ответ: 14 дней [2], затем [1] и снова [2].", response.text());
        assertEquals(List.of(2, 1), response.citedNumbers());
        assertEquals("deepseek-chat", response.model());
        assertEquals(21, response.promptTokens());
        assertEquals(7, response.completionTokens());
        assertEquals("stop", response.finishReason());
        assertTrue(response.latencyMs() >= 0);
        assertTrue(response.hasAnswer());
        assertTrue(sleeper.delays.isEmpty());
        assertEquals("deepseek-chat", client.name());
    }

    @Test
    void retries429WithExponentialBackoffThenSucceeds() throws Exception {
        ScriptedTransport transport = new ScriptedTransport(List.of(
                new TransportResponse(429, "{\"error\":\"rate\"}", "rid-429"),
                ok("ok [1]", "stop")));
        RecordingSleeper sleeper = new RecordingSleeper();
        DeepSeekClient client = new DeepSeekClient(settings(), transport, sleeper);

        LlmResponse response = client.complete(request());

        assertEquals("ok [1]", response.text());
        assertEquals(2, transport.calls.size());
        assertEquals(List.of(Duration.ofSeconds(1)), sleeper.delays);
    }

    @Test
    void retries5xxAndKeepsBackoffBounded() throws Exception {
        ScriptedTransport transport = new ScriptedTransport(List.of(
                new TransportResponse(503, "", null),
                new TransportResponse(502, "", null),
                ok("after retries [1]", "stop")));
        RecordingSleeper sleeper = new RecordingSleeper();
        DeepSeekClient client = new DeepSeekClient(settings(), transport, sleeper);

        LlmResponse response = client.complete(request());

        assertEquals("after retries [1]", response.text());
        assertEquals(3, transport.calls.size());
        assertEquals(List.of(Duration.ofSeconds(1), Duration.ofSeconds(2)), sleeper.delays);
    }

    @Test
    void doesNotRetryClientErrorsAndDoesNotLeakTheResponseBody() {
        ScriptedTransport transport = new ScriptedTransport(List.of(
                new TransportResponse(401, "{\"error\":\"" + SECRET + "\"}", "rid-401")));
        RecordingSleeper sleeper = new RecordingSleeper();
        DeepSeekClient client = new DeepSeekClient(settings(), transport, sleeper);

        LlmException error = assertThrows(LlmException.class, () -> client.complete(request()));

        assertEquals(LlmException.Kind.HTTP, error.kind());
        assertEquals(401, error.status());
        assertEquals("rid-401", error.requestId());
        assertEquals(1, transport.calls.size());
        assertTrue(sleeper.delays.isEmpty());
        assertFalse(error.getMessage().contains(SECRET));
        assertFalse(error.getMessage().contains("Authorization"));
        assertTrue(error.getMessage().contains("HTTP 401"));
    }

    @Test
    void retriesTimeoutThenFailsSafely() {
        AlwaysFailingTransport transport = new AlwaysFailingTransport(
                new HttpTimeoutException("request timed out for " + SECRET));
        RecordingSleeper sleeper = new RecordingSleeper();
        DeepSeekClient client = new DeepSeekClient(settings(), transport, sleeper);

        LlmException error = assertThrows(LlmException.class, () -> client.complete(request()));

        assertEquals(LlmException.Kind.TRANSPORT, error.kind());
        assertEquals(3, transport.calls().size(), "initial attempt + two retries");
        assertEquals(List.of(Duration.ofSeconds(1), Duration.ofSeconds(2)), sleeper.delays);
        assertFalse(error.getMessage().contains(SECRET));
        assertTrue(error.getMessage().contains("HttpTimeoutException"));
        assertFalse(error.getCause().getMessage().contains(SECRET),
                "cause is re-wrapped with a class-name-only message");
    }

    @Test
    void transportFailuresExhaustRetriesWithoutLeakingSecrets() {
        AlwaysFailingTransport transport = new AlwaysFailingTransport(
                new IOException("boom " + SECRET + " Authorization: Bearer " + SECRET));
        DeepSeekClient client = new DeepSeekClient(settings(), transport, new RecordingSleeper());

        LlmException error = assertThrows(LlmException.class, () -> client.complete(request()));

        assertEquals(LlmException.Kind.TRANSPORT, error.kind());
        assertFalse(error.getMessage().contains(SECRET));
        assertFalse(error.getCause().getMessage().contains(SECRET));
    }

    @Test
    void nothingIsPrintedToStdoutOrStderrOnFailure() throws Exception {
        PrintStream originalOut = System.out;
        PrintStream originalErr = System.err;
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        ByteArrayOutputStream err = new ByteArrayOutputStream();
        try {
            System.setOut(new PrintStream(out, true, StandardCharsets.UTF_8));
            System.setErr(new PrintStream(err, true, StandardCharsets.UTF_8));
            ScriptedTransport transport = new ScriptedTransport(List.of(
                    new TransportResponse(500, "{\"error\":\"" + SECRET + "\"}", "rid-500")));
            DeepSeekClient client = new DeepSeekClient(settings(), transport, new RecordingSleeper());

            assertThrows(LlmException.class, () -> client.complete(request()));
        } finally {
            System.setOut(originalOut);
            System.setErr(originalErr);
        }

        assertFalse(out.toString(StandardCharsets.UTF_8).contains(SECRET));
        assertFalse(err.toString(StandardCharsets.UTF_8).contains(SECRET));
        assertFalse(out.toString(StandardCharsets.UTF_8).contains("Authorization"));
    }

    @Test
    void missingApiKeyFailsBeforeAnyNetworkCall() throws Exception {
        ScriptedTransport transport = new ScriptedTransport(List.of(ok("never", "stop")));
        DeepSeekClient client = new DeepSeekClient(settings().withApiKey(""), transport, new RecordingSleeper());

        LlmException error = assertThrows(LlmException.class, () -> client.complete(request()));

        assertEquals(LlmException.Kind.CONFIG, error.kind());
        assertTrue(error.getMessage().contains("DEEPSEEK_API_KEY"));
        assertTrue(transport.calls.isEmpty());
    }

    @Test
    void malformedJsonIsAResponseErrorWithoutEchoingTheBody() {
        ScriptedTransport transport = new ScriptedTransport(List.of(
                new TransportResponse(200, "not-json " + SECRET, "rid-json")));
        DeepSeekClient client = new DeepSeekClient(settings(), transport, new RecordingSleeper());

        LlmException error = assertThrows(LlmException.class, () -> client.complete(request()));

        assertEquals(LlmException.Kind.RESPONSE, error.kind());
        assertFalse(error.getMessage().contains(SECRET));
    }

    @Test
    void missingChoicesIsAResponseError() {
        ScriptedTransport transport = new ScriptedTransport(List.of(
                new TransportResponse(200, "{\"choices\":[]}", "rid-empty")));
        DeepSeekClient client = new DeepSeekClient(settings(), transport, new RecordingSleeper());

        LlmException error = assertThrows(LlmException.class, () -> client.complete(request()));

        assertEquals(LlmException.Kind.RESPONSE, error.kind());
        assertTrue(error.getMessage().contains("no choices"));
    }

    @Test
    void emptyAnswerIsAllowedAndKeepsFinishReason() throws Exception {
        ScriptedTransport transport = new ScriptedTransport(List.of(ok("", "length")));
        DeepSeekClient client = new DeepSeekClient(settings(), transport, new RecordingSleeper());

        LlmResponse response = client.complete(request());

        assertEquals("", response.text());
        assertFalse(response.hasAnswer());
        assertEquals("length", response.finishReason());
        assertTrue(response.citedNumbers().isEmpty());
    }

    @Test
    void identicalRequestsProduceIdenticalProviderPayloads() throws Exception {
        ScriptedTransport transport = new ScriptedTransport(List.of(ok("a", "stop"), ok("a", "stop")));
        DeepSeekClient client = new DeepSeekClient(settings(), transport, new RecordingSleeper());

        client.complete(request());
        client.complete(request());

        assertEquals(transport.calls.get(0).body(), transport.calls.get(1).body());
        assertEquals(transport.calls.get(0).headers(), transport.calls.get(1).headers());
    }

    private static LlmSettings settings() {
        return LlmSettings.defaults()
                .withApiKey(SECRET)
                .withBaseUrl("https://api.test/v1/")
                .withTimeout(Duration.ofSeconds(9));
    }

    private static LlmRequest request() {
        SearchHit hit = TestHits.hit("0000000000000002", "docs/fixture-guide.md", "Retention", 5, 7,
                "The fixture corpus keeps raw evidence for 14 days.");
        Prompt prompt = PromptBuilder.build(RagMode.RAG, "Сколько дней хранится evidence?", List.of(hit));
        return new LlmRequest(RagMode.RAG, "q01", "Сколько дней хранится evidence?",
                "deepseek-chat", prompt.system(), prompt.user(), 0.0, 1024, prompt.sha256());
    }

    private static TransportResponse ok(String content, String finishReason) throws IOException {
        var root = MAPPER.createObjectNode();
        root.put("id", "chatcmpl-test");
        root.put("model", "deepseek-chat");
        var choices = root.putArray("choices");
        var choice = choices.addObject();
        choice.put("index", 0);
        var message = choice.putObject("message");
        message.put("role", "assistant");
        message.put("content", content);
        choice.put("finish_reason", finishReason);
        var usage = root.putObject("usage");
        usage.put("prompt_tokens", 21);
        usage.put("completion_tokens", 7);
        usage.put("total_tokens", 28);
        return new TransportResponse(200, MAPPER.writeValueAsString(root), "rid-200");
    }

    private record Call(URI endpoint, Map<String, String> headers, String body, Duration timeout) {
    }

    private static final class ScriptedTransport implements LlmTransport {
        private final List<Object> script;
        private final List<Call> calls = new ArrayList<>();

        private ScriptedTransport(List<Object> script) {
            this.script = script;
        }

        @Override
        public TransportResponse post(URI endpoint, Map<String, String> headers, String jsonBody, Duration timeout)
                throws IOException {
            calls.add(new Call(endpoint, Map.copyOf(headers), jsonBody, timeout));
            if (calls.size() > script.size()) {
                throw new IOException("unexpected extra call");
            }
            Object next = script.get(calls.size() - 1);
            if (next instanceof IOException io) {
                throw io;
            }
            return (TransportResponse) next;
        }
    }

    private static final class AlwaysFailingTransport implements LlmTransport {
        private final IOException failure;
        private final List<Call> calls = new ArrayList<>();

        private AlwaysFailingTransport(IOException failure) {
            this.failure = failure;
        }

        @Override
        public TransportResponse post(URI endpoint, Map<String, String> headers, String jsonBody, Duration timeout)
                throws IOException {
            calls.add(new Call(endpoint, Map.copyOf(headers), jsonBody, timeout));
            throw failure;
        }

        private List<Call> calls() {
            return calls;
        }
    }

    private static final class RecordingSleeper implements DeepSeekClient.Sleeper {
        private final List<Duration> delays = new ArrayList<>();

        @Override
        public void sleep(Duration duration) {
            delays.add(duration);
        }
    }
}
