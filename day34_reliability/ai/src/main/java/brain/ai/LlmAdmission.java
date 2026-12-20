package brain.ai;

import java.util.function.BooleanSupplier;

/** The provider transport acquires one lease for every possible egress attempt. */
public interface LlmAdmission {
    LlmAdmission NONE = (model, inputBytes, maxTokens, deadline, cancelled) -> (sent, usage) -> {};

    Lease acquire(String model, int inputBytes, int maxTokens, long deadline, BooleanSupplier cancelled)
            throws InterruptedException;

    default int maxAttempts() { return 1; }
    default long attemptTimeoutNanos() { return Long.MAX_VALUE; }
    default long callTimeoutNanos() { return Long.MAX_VALUE; }
    default long retryBaseNanos() { return 0L; }

    interface Lease {
        /** Called exactly once. A submitted attempt without trustworthy usage keeps its reservation. */
        void settle(boolean submitted, LlmTelemetry.Usage usage);
    }
}
