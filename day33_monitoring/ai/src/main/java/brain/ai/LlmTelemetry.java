package brain.ai;

import com.fasterxml.jackson.databind.JsonNode;
import java.math.BigDecimal;
import java.time.Instant;
import java.util.UUID;
import java.util.concurrent.TimeUnit;
import java.util.function.Supplier;
import java.util.regex.Pattern;

/** No provider payloads or product identities cross this boundary. */
public final class LlmTelemetry {
    enum Operation { agent_intent, agent_chat, rag_answer, note_enrich }
    public enum Status { success, error, cancelled }
    public enum Error { http_429, http_5xx, http_4xx, http_other, timeout, transport, invalid_response, refused, other }
    public enum Detail { invalid_json, invalid_utf8, invalid_response_structure, invalid_finish_reason,
                         invalid_tool_call, incomplete_stream, response_too_large, invalid_answer }
    public enum Tool { search_notes, list_tasks, count_tasks, create_task, update_task, batch_tasks, create_note }

    public record Attempt(UUID requestId, UUID callId, UUID turnId, int retryCount, Instant startedAt,
                          Instant finishedAt, long durationMs, String model, String operation, Status status,
                          Integer httpStatus, Error errorType, Usage usage, String errorDetail,
                          String sizeLimitKind, Long observedSize, Long sizeLimit) {
        public Attempt {
            if (errorDetail != null) {
                if (errorType != Error.invalid_response) throw new IllegalArgumentException("Unexpected error detail");
                try { Detail.valueOf(errorDetail); }
                catch (IllegalArgumentException unknown) { throw new IllegalArgumentException("Unknown error detail"); }
            }
            if (sizeLimitKind != null || observedSize != null || sizeLimit != null) {
                if (!Detail.response_too_large.name().equals(errorDetail) || sizeLimitKind == null
                        || observedSize == null || sizeLimit == null || sizeLimit <= 0 || observedSize <= sizeLimit)
                    throw new IllegalArgumentException("Unexpected size detail");
                try { ResponseSizeException.Limit.valueOf(sizeLimitKind); }
                catch (IllegalArgumentException unknown) { throw new IllegalArgumentException("Unknown size limit"); }
            }
        }

        public Attempt(UUID requestId, UUID callId, UUID turnId, int retryCount, Instant startedAt,
                       Instant finishedAt, long durationMs, String model, String operation, Status status,
                       Integer httpStatus, Error errorType, Usage usage, String errorDetail) {
            this(requestId, callId, turnId, retryCount, startedAt, finishedAt, durationMs, model, operation,
                    status, httpStatus, errorType, usage, errorDetail, null, null, null);
        }

        public Attempt(UUID requestId, UUID callId, UUID turnId, int retryCount, Instant startedAt,
                       Instant finishedAt, long durationMs, String model, String operation, Status status,
                       Integer httpStatus, Error errorType, Usage usage) {
            this(requestId, callId, turnId, retryCount, startedAt, finishedAt, durationMs, model, operation,
                    status, httpStatus, errorType, usage, null);
        }
    }
    public record ToolExecution(UUID requestId, UUID turnId, Instant finishedAt, Tool tool, Status status) {}
    public interface Sink {
        Sink NOOP = new Sink() {};
        default void attempt(Attempt event) {}
        default void attempt(Attempt event, String reportedModel) { attempt(event); }
        default void tool(ToolExecution event) {}
        default void cacheRequest(String operation, boolean hit) {}
    }

    public record Usage(Long input, Long output, Long cacheHit, Long cacheMiss) {
        static final Usage UNKNOWN = new Usage(null, null, null, null);
        static Usage parse(JsonNode node) {
            var input = count(node.path("prompt_tokens"));
            var output = count(node.path("completion_tokens"));
            var hit = count(node.path("prompt_cache_hit_tokens"));
            var miss = count(node.path("prompt_cache_miss_tokens"));
            if (hit == null && !node.hasNonNull("prompt_cache_hit_tokens"))
                hit = count(node.path("prompt_tokens_details").path("cached_tokens"));
            if (input != null && ((hit != null && hit > input) || (miss != null && miss > input)
                    || (hit != null && miss != null && hit != input - miss))) {
                hit = null;
                miss = null;
            } else if (input != null && hit != null && miss == null && !node.hasNonNull("prompt_cache_miss_tokens")) {
                miss = input - hit;
            } else if (input != null && miss != null && hit == null && !node.hasNonNull("prompt_cache_hit_tokens")) {
                hit = input - miss;
            }
            return new Usage(input, output, hit, miss);
        }
        private static Long count(JsonNode node) {
            return node.isIntegralNumber() && node.canConvertToLong() && node.longValue() >= 0 ? node.longValue() : null;
        }
        public BigDecimal cost(BigDecimal hitPrice, BigDecimal missPrice, BigDecimal outputPrice) {
            if (cacheHit == null || cacheMiss == null || output == null) return null;
            return hitPrice.multiply(BigDecimal.valueOf(cacheHit)).add(missPrice.multiply(BigDecimal.valueOf(cacheMiss)))
                    .add(outputPrice.multiply(BigDecimal.valueOf(output))).movePointLeft(6);
        }
    }

    private static final Pattern SAFE_MODEL = Pattern.compile("[a-zA-Z0-9][a-zA-Z0-9_.-]{0,79}");
    private static final ThreadLocal<UUID> TURN = new ThreadLocal<>();
    private static final ThreadLocal<ToolContext> TOOL_CONTEXT = new ThreadLocal<>();
    private record ToolContext(Sink sink, UUID requestId, UUID turnId) {}
    private LlmTelemetry() {}

    public static <T> T inNewTurn(Supplier<T> action) {
        var previous = TURN.get();
        TURN.set(UUID.randomUUID());
        try { return action.get(); }
        finally { if (previous == null) TURN.remove(); else TURN.set(previous); }
    }

    public static String safeModel(String model) { return SAFE_MODEL.matcher(model).matches() ? model : "other"; }

    record Call(Operation operation, UUID id, UUID turnId) {
        Call(Operation operation) { this(operation, UUID.randomUUID(), TURN.get()); }
    }
    static final class Sample {
        final UUID id = UUID.randomUUID();
        final Instant started = Instant.now();
        final long nanos = System.nanoTime();
        Integer http;
        Usage usage = Usage.UNKNOWN;
        String reportedModel;
        Status status = Status.error;
        Error error = Error.other;
        Detail detail;
        ResponseSizeException overflow;

        void record(Sink sink, String model, Call call, int retry) {
            var event = new Attempt(id, call.id(), call.turnId(), retry, started, Instant.now(),
                    TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - nanos), safeModel(model), call.operation().name(),
                    status, http, error, usage, detail == null ? null : detail.name(),
                    overflow == null ? null : overflow.sizeLimitKind(), overflow == null ? null : overflow.observedSize(),
                    overflow == null ? null : overflow.sizeLimit());
            try { sink.attempt(event, reportedModel); } catch (RuntimeException ignored) { /* telemetry is fail-open */ }
        }
    }

    static <T> T withToolContext(Sink sink, UUID requestId, Supplier<T> action) {
        var previous = TOOL_CONTEXT.get();
        TOOL_CONTEXT.set(new ToolContext(sink, requestId, TURN.get()));
        try { return action.get(); }
        finally { if (previous == null) TOOL_CONTEXT.remove(); else TOOL_CONTEXT.set(previous); }
    }

    /** Wrap only actual dispatch, after preflight and before emitting the result. */
    public static <T> T executeTool(Tool tool, Supplier<T> action) {
        var context = TOOL_CONTEXT.get();
        if (context == null) return action.get();
        Status status = Status.error;
        try {
            T result = action.get();
            status = Status.success;
            return result;
        } finally {
            try { context.sink().tool(new ToolExecution(context.requestId(), context.turnId(), Instant.now(), tool, status)); }
            catch (RuntimeException ignored) { /* telemetry is fail-open */ }
        }
    }
}
