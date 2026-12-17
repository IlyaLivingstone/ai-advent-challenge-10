package brain.ai;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.JsonNodeFactory;
import java.io.ByteArrayOutputStream;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.Flow;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.function.BooleanSupplier;
import java.util.function.Consumer;

/** Chat Completions wire protocol. Tools are never executed by the HTTP client. */
final class AgentCompletions {
    private static final Duration REQUEST_LIMIT = Duration.ofSeconds(10);
    private static final int MAX_RESPONSE_BYTES = 48_000;
    private static final long CANCEL_POLL_NANOS = Duration.ofMillis(75).toNanos();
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
        return complete(messages, tools, deadline, () -> false, null);
    }

    /** A null consumer selects the independent non-streaming intent classifier. */
    Reply complete(List<?> messages, List<?> tools, long deadline, BooleanSupplier cancelled, Consumer<String> content) {
        long end = Math.min(deadline, System.nanoTime() + REQUEST_LIMIT.toNanos());
        var payload = new LinkedHashMap<String, Object>();
        payload.put("model", model);
        payload.put("stream", content != null);
        payload.put("temperature", 0);
        payload.put("max_tokens", 1200);
        payload.put("response_format", Map.of("type", "json_object"));
        payload.put("messages", messages);
        if (!tools.isEmpty()) {
            payload.put("tools", tools);
            payload.put("tool_choice", "auto");
        }
        try {
            check(end, cancelled);
            var request = HttpRequest.newBuilder(URI.create(base.replaceAll("/+$", "") + "/chat/completions"))
                    .timeout(Duration.ofNanos(Math.max(1, end - System.nanoTime())))
                    .header("Content-Type", "application/json")
                    .header("Authorization", "Bearer " + key)
                    .POST(HttpRequest.BodyPublishers.ofString(AiAnswers.json(payload)))
                    .build();
            var pending = http.sendAsync(request, HttpResponse.BodyHandlers.ofPublisher());
            HttpResponse<Flow.Publisher<List<ByteBuffer>>> response = null;
            try {
                while (true) {
                    check(end, cancelled);
                    try {
                        response = pending.get(waitTime(end), TimeUnit.NANOSECONDS);
                        break;
                    } catch (TimeoutException interval) { /* Check cancellation even before receiving headers. */ }
                }
            } finally {
                if (response == null && !pending.cancel(true)) {
                    // The headers raced cancellation. Subscribe and close the orphaned response body.
                    pending.thenAccept(discarded -> { try (var body = new Body()) { discarded.body().subscribe(body); } });
                }
            }
            try (var body = new Body()) {
                response.body().subscribe(body);
                check(end, cancelled);
                if (response.statusCode() != 200) throw failure();
                var mediaType = response.headers().firstValue("Content-Type").orElse("");
                if (content != null && mediaType.regionMatches(true, 0, "text/event-stream", 0, 17)) {
                    var stream = new EventStream(content);
                    body.read(end, cancelled, stream::accept, stream::done);
                    return stream.reply();
                }
                // OpenAI-compatible servers may return a buffered response. It's validated in full.
                var bytes = new ByteArrayOutputStream();
                body.read(end, cancelled, buffers -> buffers.forEach(buffer -> {
                    byte[] copy = new byte[buffer.remaining()];
                    buffer.get(copy);
                    bytes.writeBytes(copy);
                }), () -> false);
                var choice = choice(AiAnswers.object(decode(bytes)));
                return validated(choice.path("message"), choice.path("finish_reason").asText());
            }
        } catch (InterruptedException interrupted) {
            Thread.currentThread().interrupt();
            throw failure();
        } catch (Exception invalid) {
            throw failure();
        }
    }

    private static JsonNode choice(JsonNode envelope) {
        var choices = envelope.path("choices");
        if (!choices.isArray() || choices.size() != 1 || !choices.get(0).isObject()) throw failure();
        return choices.get(0);
    }

    private static Reply validated(JsonNode message, String reason) {
        if (reason.equals("content_filter")) return new Reply(message, true);
        if (!message.path("role").asText().equals("assistant")) throw failure();
        if (message.path("refusal").isTextual() && !message.path("refusal").asText().isBlank())
            return new Reply(message, true);
        if (!reason.equals("stop") && !reason.equals("tool_calls")) throw failure();
        var calls = message.path("tool_calls");
        if (!calls.isMissingNode() && !calls.isNull() && !calls.isArray()) throw failure();
        if (reason.equals("tool_calls") != (calls.size() > 0)) throw failure();
        return new Reply(message, false);
    }

    private static void check(long end, BooleanSupplier cancelled) {
        if (end - System.nanoTime() <= 0 || Thread.currentThread().isInterrupted() || cancelled.getAsBoolean()) throw failure();
    }

    private static long waitTime(long end) { return Math.max(1, Math.min(CANCEL_POLL_NANOS, end - System.nanoTime())); }

    private static String decode(ByteArrayOutputStream bytes) {
        try { return StandardCharsets.UTF_8.newDecoder().decode(ByteBuffer.wrap(bytes.toByteArray())).toString(); }
        catch (java.nio.charset.CharacterCodingException invalid) { throw failure(); }
    }

    // Request just one HTTP batch at a time; all parsing and callbacks run on the turn thread.
    private static final class Body implements Flow.Subscriber<List<ByteBuffer>>, AutoCloseable {
        private final ArrayBlockingQueue<Object> events = new ArrayBlockingQueue<>(2);
        private static final Object END = new Object();
        private static final Object ERROR = new Object();
        private volatile Flow.Subscription subscription;
        private volatile boolean closed;

        @Override public void onSubscribe(Flow.Subscription value) {
            subscription = value;
            if (closed) value.cancel();
            else value.request(1);
        }
        @Override public void onNext(List<ByteBuffer> buffers) { events.add(buffers); }
        @Override public void onComplete() { events.add(END); }
        @Override public void onError(Throwable error) { events.add(ERROR); }

        void read(long end, BooleanSupplier cancelled, Consumer<List<ByteBuffer>> callback, BooleanSupplier complete) throws InterruptedException {
            int remaining = MAX_RESPONSE_BYTES;
            while (true) {
                check(end, cancelled);
                var event = events.poll(waitTime(end), TimeUnit.NANOSECONDS);
                check(end, cancelled);
                if (event == null) continue;
                if (event == ERROR) throw failure();
                if (event == END) return;
                @SuppressWarnings("unchecked") var buffers = (List<ByteBuffer>) event;
                for (var buffer : buffers) {
                    remaining -= buffer.remaining();
                    if (remaining < 0) throw failure();
                }
                callback.accept(buffers);
                if (complete.getAsBoolean()) return;
                subscription.request(1);
            }
        }

        @Override public void close() {
            closed = true;
            if (subscription != null) subscription.cancel();
        }
    }

    private static final class EventStream {
        private final Consumer<String> consumer;
        private final ByteArrayOutputStream line = new ByteArrayOutputStream();
        private final StringBuilder data = new StringBuilder();
        private final StringBuilder text = new StringBuilder();
        private final StringBuilder reasoning = new StringBuilder();
        private final List<ToolChunks> tools = new ArrayList<>();
        private boolean done;
        private boolean refused;
        private String finish;

        EventStream(Consumer<String> consumer) { this.consumer = consumer; }
        boolean done() { return done; }

        void accept(List<ByteBuffer> buffers) {
            for (var buffer : buffers) {
                while (buffer.hasRemaining()) {
                    byte b = buffer.get();
                    if (b != '\n') { line.write(b); continue; }
                    var value = decode(line);
                    line.reset();
                    if (value.endsWith("\r")) value = value.substring(0, value.length() - 1);
                    if (value.isEmpty() && !data.isEmpty()) {
                        event(data.toString());
                        data.setLength(0);
                    } else if (value.startsWith("data:")) {
                        if (!data.isEmpty()) data.append('\n');
                        data.append(value.startsWith("data: ") ? value.substring(6) : value.substring(5));
                    }
                }
            }
        }

        private void event(String payload) {
            if (done) throw failure();
            if (payload.equals("[DONE]")) {
                if (finish == null) throw failure();
                done = true;
                return;
            }
            var object = AiAnswers.object(payload);
            if (object.path("choices").isEmpty() && object.path("usage").isObject()) return;
            if (finish != null) throw failure();
            var choice = choice(object);
            if (choice.path("index").asInt(0) != 0) throw failure();
            var delta = choice.path("delta");
            if (!delta.isObject() || (delta.hasNonNull("role") && !"assistant".equals(delta.path("role").asText()))) throw failure();
            append(reasoning, delta.path("reasoning_content"));
            var rejection = delta.path("refusal");
            if (rejection.isTextual() && !rejection.textValue().isBlank()) refused = true;
            if (!choice.path("finish_reason").isNull() && !choice.path("finish_reason").isMissingNode()) {
                finish = choice.path("finish_reason").asText();
                if (finish.equals("content_filter")) refused = true;
            }
            var invocations = delta.path("tool_calls");
            if (!invocations.isMissingNode() && !invocations.isNull()) {
                if (!invocations.isArray()) throw failure();
                for (var call : invocations) {
                    if (!text.toString().isBlank()) throw failure();
                    var index = call.path("index");
                    if (!index.isIntegralNumber() || !index.canConvertToInt() || index.intValue() < 0
                            || index.intValue() >= 6 || index.intValue() > tools.size()) throw failure();
                    if (index.intValue() == tools.size()) tools.add(new ToolChunks());
                    tools.get(index.intValue()).append(call);
                }
            }
            var chunk = delta.path("content");
            append(text, chunk);
            if (!tools.isEmpty() && !text.toString().isBlank()) throw failure();
            if (chunk.isTextual() && tools.isEmpty() && !refused && (finish == null || finish.equals("stop")))
                consumer.accept(chunk.textValue());
        }

        Reply reply() {
            if (!done || !data.isEmpty() || line.size() != 0) throw failure();
            var message = JsonNodeFactory.instance.objectNode().put("role", "assistant");
            if (refused) return new Reply(message, true);
            if (text.isEmpty()) message.putNull("content");
            else message.put("content", text.toString());
            if (!reasoning.isEmpty()) message.put("reasoning_content", reasoning.toString());
            if (!tools.isEmpty()) {
                var calls = message.putArray("tool_calls");
                tools.forEach(call -> calls.add(call.value()));
            }
            return validated(message, finish);
        }
    }

    private static final class ToolChunks {
        private final StringBuilder id = new StringBuilder(), type = new StringBuilder(), name = new StringBuilder(), arguments = new StringBuilder();

        void append(JsonNode call) {
            AgentCompletions.append(id, call.path("id"));
            if (call.hasNonNull("type")) {
                if (!"function".equals(call.path("type").asText())) throw failure();
                if (type.isEmpty()) type.append("function");
            }
            AgentCompletions.append(name, call.path("function").path("name"));
            AgentCompletions.append(arguments, call.path("function").path("arguments"));
        }

        JsonNode value() {
            var node = JsonNodeFactory.instance.objectNode().put("id", id.toString()).put("type", type.toString());
            node.putObject("function").put("name", name.toString()).put("arguments", arguments.toString());
            return node;
        }
    }

    private static void append(StringBuilder target, JsonNode chunk) {
        if (chunk.isNull() || chunk.isMissingNode()) return;
        if (!chunk.isTextual()) throw failure();
        target.append(chunk.textValue());
    }

    private static AiFailure failure() { return new AiFailure("Облачный ИИ временно недоступен"); }
}
