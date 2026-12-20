package brain.ai;

/** Safe to propagate across the agent boundary: no provider text, cause or callback exceptions. */
public final class ResponseSizeException extends RuntimeException {
    enum Limit {
        stream_bytes(2 * 1024 * 1024), event_chars(64_000), body_bytes(48_000), body_chars(24_000);

        final int max;
        Limit(int max) { this.max = max; }
        void check(long observed) {
            if (observed > max) throw new ResponseSizeException(this, observed);
        }
    }

    private final Limit limit;
    private final long observed;

    private ResponseSizeException(Limit limit, long observed) {
        super("Ответ ИИ превысил допустимый размер", null, false, false);
        this.limit = limit;
        this.observed = observed;
    }

    public String sizeLimitKind() { return limit.name(); }
    /** Amount observed when the reader stopped, not an estimate of the full response. */
    public long observedSize() { return observed; }
    public long sizeLimit() { return limit.max; }
}
