package brain.ai;

/** Safe failure text for persisted status; never chain provider payloads. */
final class AiFailure extends RuntimeException {
    AiFailure(String message) { super(message); }
}
