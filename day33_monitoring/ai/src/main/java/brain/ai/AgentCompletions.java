package brain.ai;

import static brain.ai.LlmTelemetry.Detail.*;
import static brain.ai.LlmTelemetry.Error.*;
import static brain.ai.LlmRejection.Reason.*;
import static brain.ai.ResponseSizeException.Limit.*;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.JsonNodeFactory;
import java.io.ByteArrayOutputStream;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.ByteBuffer;
import java.nio.CharBuffer;
import java.nio.charset.CharsetDecoder;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.time.Instant;
import java.time.ZonedDateTime;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.CancellationException;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.Flow;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.ThreadLocalRandom;
import java.util.concurrent.TimeoutException;
import java.util.function.BooleanSupplier;
import java.util.function.Consumer;
import java.util.function.Supplier;

/** Chat Completions wire protocol. Tools are never executed by the HTTP client. */
final class AgentCompletions {
    private static final Duration REQUEST_LIMIT = Duration.ofSeconds(10);
    private static final long CANCEL_POLL_NANOS = Duration.ofMillis(75).toNanos();
    private final String key;
    private final String base;
    private final String model;
    private final LlmTelemetry.Sink telemetry;
    private final LlmAdmission admission;
    private final HttpClient http;

    AgentCompletions(String key, String base, String model) {
        this(key, base, model, LlmTelemetry.Sink.NOOP);
    }

    AgentCompletions(String key, String base, String model, LlmTelemetry.Sink telemetry) {
        this(key, base, model, telemetry, LlmAdmission.NONE);
    }

    AgentCompletions(String key, String base, String model, LlmTelemetry.Sink telemetry, LlmAdmission admission) {
        this.key = key;
        this.base = base;
        this.model = model;
        this.telemetry = telemetry;
        this.admission = admission;
        var client = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(4));
        if (admission != LlmAdmission.NONE) client.version(HttpClient.Version.HTTP_1_1);
        http = client.build();
    }

    boolean available() { return !key.isBlank(); }
    boolean guarded() { return admission != LlmAdmission.NONE; }
    void requireAvailable() {
        if (available()) return;
        if (guarded()) throw new LlmRejection(llm_unavailable, null);
        throw failure();
    }

    record Reply(JsonNode message, boolean refused, UUID requestId) {
        Reply(JsonNode message, boolean refused) { this(message, refused, null); }
    }

    <T> T dispatchTool(UUID requestId, Supplier<T> action) { return LlmTelemetry.withToolContext(telemetry, requestId, action); }

    Reply complete(List<?> messages, List<?> tools, long deadline) {
        return complete(messages, tools, deadline, () -> false, null);
    }

    /** A null consumer selects the independent non-streaming intent classifier. */
    Reply complete(List<?> messages, List<?> tools, long deadline, BooleanSupplier cancelled, Consumer<String> content) {
        var operation = content == null ? LlmTelemetry.Operation.agent_intent : LlmTelemetry.Operation.agent_chat;
        return complete(messages, tools, deadline, cancelled, content, new LlmTelemetry.Call(operation), 0);
    }

    Reply complete(List<?> messages, List<?> tools, long deadline, BooleanSupplier cancelled, Consumer<String> content,
                   LlmTelemetry.Call call, int retry) {
        return complete(messages, tools, deadline, cancelled, content, call, retry, true);
    }

    Reply complete(List<?> messages, List<?> tools, long deadline, BooleanSupplier cancelled, Consumer<String> content,
                   LlmTelemetry.Call call, int retry, boolean allowTransientRetry) {
        return complete(messages, tools, deadline, cancelled, content, call, retry, allowTransientRetry, null);
    }

    Reply complete(List<?> messages, List<?> tools, long deadline, BooleanSupplier cancelled, Consumer<String> content,
                   LlmTelemetry.Call call, int retry, boolean allowTransientRetry, Runnable dispatched) {
        boolean agent = call.operation() == LlmTelemetry.Operation.agent_intent || call.operation() == LlmTelemetry.Operation.agent_chat;
        long end = agent ? Math.min(deadline, System.nanoTime() + REQUEST_LIMIT.toNanos()) : deadline;
        var payload = new LinkedHashMap<String, Object>();
        payload.put("model", model);
        payload.put("stream", content != null);
        payload.put("temperature", 0);
        int maxTokens = LlmPolicy.maxTokens(call.operation());
        payload.put("max_tokens", maxTokens);
        if (agent) payload.put("response_format", Map.of("type", "json_object"));
        if (content != null) payload.put("stream_options", Map.of("include_usage", true));
        payload.put("messages", messages);
        if (!tools.isEmpty()) {
            payload.put("tools", tools);
            payload.put("tool_choice", "auto");
        }
        String serialized = AiAnswers.json(payload);
        if (admission == LlmAdmission.NONE) return attempt(serialized, content, call, retry, agent, maxTokens, end, 0, cancelled, dispatched);

        long callEnd = Math.min(end, System.nanoTime() + admission.callTimeoutNanos());
        boolean[] startedOutput = {false};
        Consumer<String> observed = content == null ? null : delta -> {
            // Even internal progress is treated as committed: never risk replaying a stream.
            startedOutput[0] = true;
            content.accept(delta);
        };
        for (int n = retry;; n++) {
            try {
                return attempt(serialized, observed, call, n, agent, maxTokens, callEnd, admission.attemptTimeoutNanos(), cancelled, dispatched);
            } catch (WireFailure failure) {
                boolean transientFailure = switch (failure.type) {
                    case http_429, http_5xx, timeout, transport -> true;
                    default -> false;
                };
                if (!allowTransientRetry || !transientFailure || startedOutput[0] || n + 1 >= admission.maxAttempts()) {
                    throw rejection(failure);
                }
                long baseDelay = admission.retryBaseNanos() << Math.min(n, 2);
                long delay = Math.max(failure.retryAfterNanos,
                        baseDelay + ThreadLocalRandom.current().nextLong(Math.max(1, baseDelay / 2)));
                if (delay >= callEnd - System.nanoTime()) throw rejection(failure);
                try { backoff(delay, callEnd, cancelled); }
                catch (WireFailure expired) { throw rejection(expired); }
            }
        }
    }

    private Reply attempt(String serialized, Consumer<String> content, LlmTelemetry.Call call, int retry,
                          boolean agent, int maxTokens, long callEnd, long attemptLimit, BooleanSupplier cancelled, Runnable dispatched) {
        boolean guarded = admission != LlmAdmission.NONE;
        LlmTelemetry.Sample sample = null;
        LlmAdmission.Lease lease = null;
        boolean submitted = false;
        try {
            requireAvailable();
            check(callEnd, cancelled);
            if (guarded) lease = admission.acquire(model, serialized.getBytes(StandardCharsets.UTF_8).length,
                    maxTokens, callEnd, cancelled);
            long end = guarded ? Math.min(callEnd, System.nanoTime() + attemptLimit) : callEnd;
            var request = HttpRequest.newBuilder(URI.create(base.replaceAll("/+$", "") + "/chat/completions"))
                    .timeout(Duration.ofNanos(Math.max(1, end - System.nanoTime())))
                    .header("Content-Type", "application/json")
                    .header("Authorization", "Bearer " + key)
                    .POST(HttpRequest.BodyPublishers.ofString(serialized))
                    .build();
            check(end, cancelled);
            var measured = new LlmTelemetry.Sample();
            submitted = true; // An exception from sendAsync does not prove the wire was untouched.
            var pending = http.sendAsync(request, HttpResponse.BodyHandlers.ofPublisher());
            sample = measured;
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
                sample.http = response.statusCode();
                response.body().subscribe(body);
                check(end, cancelled);
                if (response.statusCode() != 200) throw new WireFailure(httpError(response.statusCode()),
                        retryAfter(response.headers().firstValue("Retry-After").orElse("")));
                if (dispatched != null) dispatched.run();
                var mediaType = response.headers().firstValue("Content-Type").orElse("");
                Reply reply;
                if (content != null && mediaType.regionMatches(true, 0, "text/event-stream", 0, 17)) {
                    var stream = new EventStream(content, measured);
                    body.read(end, cancelled, stream_bytes, stream::accept, stream::done);
                    reply = stream.reply();
                } else {
                    // OpenAI-compatible servers may return a buffered response.
                    var bytes = new ByteArrayOutputStream();
                    body.read(end, cancelled, body_bytes, buffers -> buffers.forEach(buffer -> {
                        byte[] copy = new byte[buffer.remaining()];
                        buffer.get(copy);
                        bytes.writeBytes(copy);
                    }), () -> false);
                    var envelope = envelope(decode(bytes), body_chars);
                    sample.reportedModel = envelope.path("model").textValue();
                    sample.usage = LlmTelemetry.Usage.parse(envelope.path("usage"));
                    var choice = choice(envelope);
                    reply = validated(choice.path("message"), choice.path("finish_reason").asText());
                }
                if (!agent) body_chars.check(reply.message().path("content").asText("").length());
                // JSON mode can replace non-JSON output with spaces even on finish_reason=stop.
                if (call.operation() == LlmTelemetry.Operation.agent_chat && !reply.refused()
                        && reply.message().path("tool_calls").size() == 0
                        && reply.message().path("content").asText("").isBlank()) throw new EmptyChatReplyException();
                sample.status = reply.refused() ? LlmTelemetry.Status.error : LlmTelemetry.Status.success;
                sample.error = reply.refused() ? refused : null;
                return new Reply(reply.message(), reply.refused(), sample.id);
            }
        } catch (InterruptedException interrupted) {
            Thread.currentThread().interrupt();
            cancel(sample);
            if (guarded) throw new CancellationException();
            throw failure();
        } catch (LlmRejection rejection) {
            throw rejection;
        } catch (Exception invalid) {
            if (invalid instanceof CancellationException || Thread.currentThread().isInterrupted() || cancelled.getAsBoolean()) {
                cancel(sample);
                if (guarded) throw new CancellationException();
            } else if (sample != null) {
                sample.error = switch (invalid) {
                    case WireFailure wire -> wire.type;
                    case EmptyChatReplyException empty -> {
                        sample.detail = invalid_answer;
                        yield invalid_response;
                    }
                    case ChatLengthException truncated -> {
                        sample.detail = invalid_finish_reason;
                        yield invalid_response;
                    }
                    case ExecutionException execution -> execution.getCause() instanceof java.net.http.HttpTimeoutException ? timeout : transport;
                    case ResponseSizeException overflow -> {
                        sample.detail = response_too_large;
                        sample.overflow = overflow;
                        yield invalid_response;
                    }
                    case AiFailure rejected -> {
                        sample.detail = rejected.detail == null ? invalid_answer : rejected.detail;
                        yield invalid_response;
                    }
                    default -> other;
                };
            }
            if (guarded && invalid instanceof WireFailure wire) throw wire;
            if (guarded && invalid instanceof ExecutionException) throw new WireFailure(
                    invalid.getCause() instanceof java.net.http.HttpTimeoutException ? timeout : transport);
            if (sample != null && sample.overflow != null) throw sample.overflow;
            if (invalid instanceof EmptyChatReplyException empty) throw empty;
            if (invalid instanceof ChatLengthException truncated && call.operation() == LlmTelemetry.Operation.agent_chat)
                throw truncated;
            if (sample != null && sample.detail != null) throw invalid(sample.detail);
            throw failure();
        } finally {
            try {
                if (sample != null) sample.record(telemetry, model, call, retry);
            } finally {
                if (lease != null) lease.settle(submitted, sample == null ? LlmTelemetry.Usage.UNKNOWN : sample.usage);
            }
        }
    }

    private static LlmRejection rejection(WireFailure failure) {
        Integer retryAfter = failure.retryAfterNanos == 0 ? null
                : Math.toIntExact(Math.min(86400, 1 + (failure.retryAfterNanos - 1) / 1_000_000_000));
        return new LlmRejection(failure.type == timeout ? llm_timeout : llm_unavailable, retryAfter);
    }

    private static long retryAfter(String header) {
        if (header.isBlank()) return 0;
        try {
            if (header.matches("[0-9]{1,10}")) return TimeUnit.SECONDS.toNanos(Long.parseLong(header));
            return Math.max(0, Duration.between(Instant.now(),
                    ZonedDateTime.parse(header, DateTimeFormatter.RFC_1123_DATE_TIME).toInstant()).toNanos());
        } catch (RuntimeException invalid) { return 0; }
    }

    private static void backoff(long delay, long deadline, BooleanSupplier cancelled) {
        long until = System.nanoTime() + delay;
        for (;;) {
            check(deadline, cancelled);
            long remaining = until - System.nanoTime();
            if (remaining <= 0) return;
            try { TimeUnit.NANOSECONDS.sleep(Math.min(CANCEL_POLL_NANOS, remaining)); }
            catch (InterruptedException interrupted) {
                Thread.currentThread().interrupt();
                throw new CancellationException();
            }
        }
    }

    private static void cancel(LlmTelemetry.Sample sample) {
        if (sample != null) { sample.status = LlmTelemetry.Status.cancelled; sample.error = null; }
    }

    private static LlmTelemetry.Error httpError(int status) {
        if (status == 429) return http_429;
        if (status >= 500 && status <= 599) return http_5xx;
        if (status >= 400 && status <= 499) return http_4xx;
        return http_other;
    }

    private static final class WireFailure extends RuntimeException {
        private final LlmTelemetry.Error type;
        private final long retryAfterNanos;
        WireFailure(LlmTelemetry.Error type) { this(type, 0); }
        WireFailure(LlmTelemetry.Error type, long retryAfterNanos) {
            this.type = type;
            this.retryAfterNanos = retryAfterNanos;
        }
    }

    private static JsonNode envelope(String payload, ResponseSizeException.Limit limit) {
        limit.check(payload.length());
        try { return AiAnswers.object(payload, limit.max); }
        catch (AiFailure malformed) { throw invalid(invalid_json); }
    }

    private static JsonNode choice(JsonNode envelope) {
        var choices = envelope.path("choices");
        if (!choices.isArray() || choices.size() != 1 || !choices.get(0).isObject()) throw invalid(invalid_response_structure);
        return choices.get(0);
    }

    private static Reply validated(JsonNode message, String reason) {
        if (reason.equals("content_filter")) return new Reply(message, true);
        if (!message.path("role").asText().equals("assistant")) throw invalid(invalid_response_structure);
        if (message.path("refusal").isTextual() && !message.path("refusal").asText().isBlank())
            return new Reply(message, true);
        if (reason.equals("length")) throw new ChatLengthException();
        if (!reason.equals("stop") && !reason.equals("tool_calls")) throw invalid(invalid_finish_reason);
        var calls = message.path("tool_calls");
        if (!calls.isMissingNode() && !calls.isNull() && !calls.isArray()) throw invalid(invalid_tool_call);
        if (reason.equals("tool_calls") != (calls.size() > 0)) throw invalid(invalid_tool_call);
        return new Reply(message, false);
    }

    private static void check(long end, BooleanSupplier cancelled) {
        if (Thread.currentThread().isInterrupted() || cancelled.getAsBoolean()) throw new CancellationException();
        if (end - System.nanoTime() <= 0) throw new WireFailure(timeout);
    }

    private static long waitTime(long end) { return Math.max(1, Math.min(CANCEL_POLL_NANOS, end - System.nanoTime())); }

    private static String decode(ByteArrayOutputStream bytes) {
        try { return StandardCharsets.UTF_8.newDecoder().decode(ByteBuffer.wrap(bytes.toByteArray())).toString(); }
        catch (java.nio.charset.CharacterCodingException malformed) { throw invalid(invalid_utf8); }
    }

    // Request just one HTTP batch at a time; all parsing and callbacks run on the turn thread.
    private static final class Body implements Flow.Subscriber<List<ByteBuffer>>, AutoCloseable {
        private final ArrayBlockingQueue<Object> events = new ArrayBlockingQueue<>(2);
        private static final Object END = new Object();
        private volatile Flow.Subscription subscription;
        private volatile boolean closed;

        @Override public void onSubscribe(Flow.Subscription value) {
            subscription = value;
            if (closed) value.cancel();
            else value.request(1);
        }
        @Override public void onNext(List<ByteBuffer> buffers) { events.add(buffers); }
        @Override public void onComplete() { events.add(END); }
        @Override public void onError(Throwable error) { events.add(new WireFailure(error instanceof java.net.http.HttpTimeoutException ? timeout : transport)); }

        void read(long end, BooleanSupplier cancelled, ResponseSizeException.Limit limit,
                  Consumer<List<ByteBuffer>> callback, BooleanSupplier complete) throws InterruptedException {
            long observed = 0;
            while (true) {
                check(end, cancelled);
                var event = events.poll(waitTime(end), TimeUnit.NANOSECONDS);
                check(end, cancelled);
                if (event == null) continue;
                if (event instanceof WireFailure failure) throw failure;
                if (event == END) return;
                @SuppressWarnings("unchecked") var buffers = (List<ByteBuffer>) event;
                for (var buffer : buffers) {
                    observed += buffer.remaining();
                    limit.check(observed);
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
        private final LlmTelemetry.Sample measured;
        private final CharsetDecoder decoder = StandardCharsets.UTF_8.newDecoder();
        private final ByteBuffer input = ByteBuffer.allocate(4096);
        private final CharBuffer decoded = CharBuffer.allocate(4096);
        private final StringBuilder line = new StringBuilder();
        private boolean ignoredLine;
        private final StringBuilder data = new StringBuilder();
        private final StringBuilder text = new StringBuilder();
        private boolean hasText;
        private final StringBuilder reasoning = new StringBuilder();
        private final List<ToolChunks> tools = new ArrayList<>();
        private boolean done;
        private boolean refused;
        private String finish;

        EventStream(Consumer<String> consumer, LlmTelemetry.Sample measured) { this.consumer = consumer; this.measured = measured; }
        boolean done() { return done; }

        void accept(List<ByteBuffer> buffers) {
            for (var buffer : buffers) {
                while (buffer.hasRemaining()) {
                    int count = Math.min(input.remaining(), buffer.remaining());
                    input.put(buffer.slice(buffer.position(), count));
                    buffer.position(buffer.position() + count);
                    input.flip();
                    if (decoder.decode(input, decoded, false).isError()) throw invalid(invalid_utf8);
                    input.compact(); // retain any split UTF-8 code point
                    decoded.flip();
                    while (decoded.hasRemaining()) accept(decoded.get());
                    decoded.clear();
                }
            }
        }

        // Never accumulate comments or an entire unterminated line before applying the event cap.
        private void accept(char c) {
            if (c == '\n') {
                if (!ignoredLine) {
                    if (!line.isEmpty() && line.charAt(line.length() - 1) == '\r') line.setLength(line.length() - 1);
                    if (line.isEmpty() && !data.isEmpty()) {
                        event(data.toString());
                        data.setLength(0);
                    } else if (line.length() >= 5) {
                        if (!data.isEmpty()) data.append('\n');
                        data.append(line, payloadStart(), line.length());
                    }
                }
                ignoredLine = false;
                line.setLength(0);
            } else if (!ignoredLine) {
                line.append(c);
                if (line.length() == 5 && line.indexOf("data:") != 0) ignoredLine = true;
                if (line.length() >= 5 && !ignoredLine) {
                    int chars = line.length() - payloadStart() - (c == '\r' ? 1 : 0);
                    event_chars.check((data.isEmpty() ? 0 : data.length() + 1) + chars);
                }
            }
        }

        private int payloadStart() { return line.length() > 5 && line.charAt(5) == ' ' ? 6 : 5; }

        private void event(String payload) {
            if (done) throw invalid(invalid_response_structure);
            if (payload.equals("[DONE]")) {
                if (finish == null) throw invalid(incomplete_stream);
                done = true;
                return;
            }
            var object = envelope(payload, event_chars);
            if (object.path("model").isTextual()) measured.reportedModel = object.path("model").textValue();
            if (object.path("choices").isEmpty() && object.path("usage").isObject()) {
                if (finish != null) measured.usage = LlmTelemetry.Usage.parse(object.path("usage"));
                return;
            }
            if (finish != null) throw invalid(invalid_response_structure);
            var choice = choice(object);
            if (choice.path("index").asInt(0) != 0) throw invalid(invalid_response_structure);
            var delta = choice.path("delta");
            if (!delta.isObject() || (delta.hasNonNull("role") && !"assistant".equals(delta.path("role").asText())))
                throw invalid(invalid_response_structure);
            append(reasoning, delta.path("reasoning_content"));
            var rejection = delta.path("refusal");
            if (rejection.isTextual() && !rejection.textValue().isBlank()) refused = true;
            if (!choice.path("finish_reason").isNull() && !choice.path("finish_reason").isMissingNode()) {
                finish = choice.path("finish_reason").asText();
                if (object.path("usage").isObject()) measured.usage = LlmTelemetry.Usage.parse(object.path("usage"));
                if (finish.equals("content_filter")) refused = true;
            }
            var invocations = delta.path("tool_calls");
            if (!invocations.isMissingNode() && !invocations.isNull()) {
                if (!invocations.isArray()) throw invalid(invalid_tool_call);
                for (var call : invocations) {
                    if (hasText) throw invalid(invalid_tool_call);
                    var index = call.path("index");
                    if (!index.isIntegralNumber() || !index.canConvertToInt() || index.intValue() < 0
                            || index.intValue() >= 6 || index.intValue() > tools.size()) throw invalid(invalid_tool_call);
                    if (index.intValue() == tools.size()) tools.add(new ToolChunks());
                    tools.get(index.intValue()).append(call);
                }
            }
            var chunk = delta.path("content");
            append(text, chunk);
            if (chunk.isTextual() && !chunk.textValue().isBlank()) hasText = true;
            if (!tools.isEmpty() && hasText) throw invalid(invalid_tool_call);
            if (chunk.isTextual() && tools.isEmpty() && !refused && (finish == null || finish.equals("stop")))
                consumer.accept(chunk.textValue());
        }

        Reply reply() {
            if (!done || !data.isEmpty() || !line.isEmpty() || input.position() != 0) throw invalid(incomplete_stream);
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
                if (!"function".equals(call.path("type").asText())) throw invalid(invalid_tool_call);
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
        if (!chunk.isTextual()) throw invalid(invalid_response_structure);
        body_chars.check((long) target.length() + chunk.textValue().length());
        target.append(chunk.textValue());
    }

    private static AiFailure invalid(LlmTelemetry.Detail detail) {
        return new AiFailure("Облачный ИИ временно недоступен", detail);
    }

    private static AiFailure failure() { return new AiFailure("Облачный ИИ временно недоступен"); }
}
