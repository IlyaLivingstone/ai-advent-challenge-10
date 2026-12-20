package brain.ai;

/** Safe application-level failures; provider payloads never enter the response. */
public final class LlmRejection extends RuntimeException {
    public enum Reason {
        llm_rate_limited(429, "Слишком много запросов к ИИ. Попробуйте позже."),
        llm_budget_exhausted(429, "Дневной лимит ИИ исчерпан. Поиск и заметки доступны."),
        llm_busy(503, "ИИ занят. Попробуйте чуть позже."),
        llm_unavailable(503, "ИИ временно недоступен. Поиск и заметки работают."),
        llm_timeout(504, "ИИ не ответил вовремя. Попробуйте снова или уточните запрос.");

        private final int status;
        private final String message;
        Reason(int status, String message) { this.status = status; this.message = message; }
        public int status() { return status; }
    }

    private final Reason reason;
    private final Integer retryAfterSeconds;

    public LlmRejection(Reason reason, Integer retryAfterSeconds) {
        super(reason.message);
        this.reason = reason;
        this.retryAfterSeconds = retryAfterSeconds;
    }
    public Reason reason() { return reason; }
    public Integer retryAfterSeconds() { return retryAfterSeconds; }
}
