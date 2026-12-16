package brain.ai;

import com.fasterxml.jackson.databind.JsonNode;
import java.io.ByteArrayOutputStream;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.concurrent.TimeUnit;

/** Chat Completions wire protocol. Tools are never executed by the HTTP client. */
final class AgentCompletions {
    private static final Duration REQUEST_LIMIT = Duration.ofSeconds(10);
    private static final int MAX_RESPONSE_BYTES = 48_000;
    private final String key;
    private final String base;
    private final String model;
    private final HttpClient http = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(4)).build();

    AgentCompletions(String key, String base, String model) {
        this.key = key;
        this.base = base;
        this.model = model;
    }

    boolean available() { return !key.isBlank(); }

    record Reply(JsonNode message, boolean refused) {}

    Reply complete(List<?> messages, List<?> tools, long deadline) {
        long remaining = Math.min(REQUEST_LIMIT.toNanos(), deadline - System.nanoTime());
        if (remaining <= 0 || Thread.currentThread().isInterrupted()) throw failure();
        var payload = new LinkedHashMap<String, Object>();
        payload.put("model", model);
        payload.put("stream", false);
        payload.put("temperature", 0);
        payload.put("max_tokens", 1200);
        payload.put("response_format", Map.of("type", "json_object"));
        payload.put("messages", messages);
        if (!tools.isEmpty()) {
            payload.put("tools", tools);
            payload.put("tool_choice", "auto");
        }
        try {
            var request = HttpRequest.newBuilder(URI.create(base.replaceAll("/+$", "") + "/chat/completions"))
                    .timeout(Duration.ofNanos(remaining))
                    .header("Content-Type", "application/json")
                    .header("Authorization", "Bearer " + key)
                    .POST(HttpRequest.BodyPublishers.ofString(AiAnswers.json(payload)))
                    .build();
            var pending = http.sendAsync(request, AgentCompletions::boundedBody);
            HttpResponse<String> response;
            try {
                response = pending.get(Math.max(1, Math.min(remaining, deadline - System.nanoTime())), TimeUnit.NANOSECONDS);
            } finally {
                if (!pending.isDone()) pending.cancel(true);
            }
            if (response.statusCode() != 200) throw failure();
            var choices = AiAnswers.object(response.body()).path("choices");
            if (!choices.isArray() || choices.size() != 1) throw failure();
            var choice = choices.get(0);
            var message = choice.path("message");
            var reason = choice.path("finish_reason").asText();
            if (reason.equals("content_filter")) return new Reply(message, true);
            if (!message.path("role").asText().equals("assistant")) throw failure();
            if (message.path("refusal").isTextual() && !message.path("refusal").asText().isBlank())
                return new Reply(message, true);
            if (!reason.equals("stop") && !reason.equals("tool_calls")) throw failure();
            var calls = message.path("tool_calls");
            if (!calls.isMissingNode() && !calls.isNull() && !calls.isArray()) throw failure();
            if (reason.equals("tool_calls") != (calls.size() > 0)) throw failure();
            return new Reply(message, false);
        } catch (InterruptedException interrupted) {
            Thread.currentThread().interrupt();
            throw failure();
        } catch (Exception invalid) {
            throw failure();
        }
    }

    private static HttpResponse.BodySubscriber<String> boundedBody(HttpResponse.ResponseInfo info) {
        if (info.statusCode() != 200) return HttpResponse.BodySubscribers.replacing("");
        var bytes = new ByteArrayOutputStream();
        return HttpResponse.BodySubscribers.mapping(HttpResponse.BodySubscribers.ofByteArrayConsumer(
                (Optional<byte[]> chunk) -> chunk.ifPresent(value -> {
                    if (value.length > MAX_RESPONSE_BYTES - bytes.size()) throw failure();
                    bytes.writeBytes(value);
                })), ignored -> bytes.toString(StandardCharsets.UTF_8));
    }

    private static AiFailure failure() { return new AiFailure("Облачный ИИ временно недоступен"); }
}
