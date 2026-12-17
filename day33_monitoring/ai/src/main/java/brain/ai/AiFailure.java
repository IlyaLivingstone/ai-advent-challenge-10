package brain.ai;

/** Safe failure text for persisted status; never chain provider payloads. */
final class AiFailure extends RuntimeException {
    final LlmTelemetry.Detail detail;

    AiFailure(String message) { this(message, null); }

    AiFailure(String message, LlmTelemetry.Detail detail) {
        super(message);
        this.detail = detail;
    }
}
