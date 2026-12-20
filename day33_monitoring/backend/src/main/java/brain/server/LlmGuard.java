package brain.server;

import static brain.ai.LlmRejection.Reason.*;

import brain.ai.LlmAdmission;
import brain.ai.LlmRejection;
import io.micrometer.core.instrument.MeterRegistry;
import java.math.BigDecimal;
import java.time.Clock;
import java.time.Duration;
import java.time.LocalDate;
import java.time.ZoneOffset;
import java.time.temporal.ChronoUnit;
import java.util.ArrayDeque;
import java.util.UUID;
import java.util.concurrent.CancellationException;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.function.BooleanSupplier;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.core.env.Environment;
import org.springframework.dao.DataAccessException;
import org.springframework.stereotype.Component;
import org.springframework.transaction.TransactionException;

@Component
final class LlmGuard implements LlmAdmission {
    private static final String METRIC = "second_brain_llm_";
    private static final long POLL_NS = TimeUnit.MILLISECONDS.toNanos(20);
    private final LlmLedger ledger;
    private final MeterRegistry meters;
    private final Clock clock;
    private final Object slots = new Object();
    private final ArrayDeque<Object> waiters = new ArrayDeque<>();
    private final int maxInFlight, maxQueue;
    private final AtomicInteger active = new AtomicInteger(), queued = new AtomicInteger();
    private final int userMax, userSeconds, attempts;
    private final long queueNanos, attemptNanos, callNanos, retryNanos;
    private final BigDecimal ceiling;
    private final LlmTariffs tariffs;

    enum Operation { agent_turn, conversation, rag_answer, note_enrich }
    enum Channel { http, sse }

    @Autowired LlmGuard(LlmLedger ledger, MeterRegistry meters, Environment env, LlmTariffs tariffs) {
        this(ledger, meters, env, Clock.systemUTC(), tariffs);
    }

    LlmGuard(LlmLedger ledger, MeterRegistry meters, Environment env, Clock clock) {
        this(ledger, meters, env, clock, new LlmTariffs(env));
    }

    private LlmGuard(LlmLedger ledger, MeterRegistry meters, Environment env, Clock clock, LlmTariffs tariffs) {
        this.ledger = ledger;
        this.meters = meters;
        this.clock = clock;
        this.tariffs = tariffs;
        maxInFlight = setting(env, "MAX_IN_FLIGHT", 2, 1, 16);
        maxQueue = setting(env, "MAX_QUEUE", 2, 0, 32);
        userMax = setting(env, "USER_MAX_REQUESTS", 3, 1, 100000);
        userSeconds = setting(env, "USER_WINDOW_SECONDS", 60, 1, 86400);
        attempts = setting(env, "MAX_ATTEMPTS", 2, 1, 3);
        queueNanos = ms(env, "QUEUE_WAIT_MS", 250, 1, 2000);
        attemptNanos = ms(env, "ATTEMPT_TIMEOUT_MS", 4000, 50, 25000);
        callNanos = ms(env, "CALL_TIMEOUT_MS", 10000, 50, 25000);
        retryNanos = ms(env, "RETRY_BASE_MS", 100, 10, 1000);
        ceiling = new BigDecimal(env.getProperty("BRAIN_LLM_DAILY_BUDGET_USD", "0.10"));
        if (ceiling.signum() < 0 || ceiling.compareTo(new BigDecimal("10000")) > 0) {
            throw new IllegalArgumentException("Invalid BRAIN_LLM_DAILY_BUDGET_USD");
        }
        meters.gauge(METRIC + "in_flight", active);
        meters.gauge(METRIC + "queued", queued);
        meters.gauge(METRIC + "budget_remaining_usd", this, LlmGuard::remaining);
        meters.counter(METRIC + "budget_reconciliation_failures");
        for (var operation : Operation.values()) meters.counter(METRIC + "logical_requests", "operation", operation.name());
        for (var reason : LlmRejection.Reason.values()) {
            meters.counter(METRIC + "admission_rejections", "reason", reason.name());
            for (var channel : Channel.values()) failureCounter(reason, channel);
        }
    }

    void requested(Operation operation) { meters.counter(METRIC + "logical_requests", "operation", operation.name()).increment(); }

    void reported(LlmRejection rejection, Channel channel) { failureCounter(rejection.reason(), channel).increment(); }

    private io.micrometer.core.instrument.Counter failureCounter(LlmRejection.Reason reason, Channel channel) {
        return meters.counter(METRIC + "terminal_failures", "reason", reason.name(), "channel", channel.name());
    }

    /** One authenticated product request, independent of the number of wire attempts or tool steps. */
    void admitUser(UUID owner) {
        var now = clock.instant().truncatedTo(ChronoUnit.MILLIS);
        try {
            var until = ledger.admitUser(owner, now, userSeconds, userMax);
            if (until != null) throw reject(llm_rate_limited, ceilSeconds(Duration.between(now, until)));
        } catch (DataAccessException | TransactionException e) {
            throw reject(llm_unavailable, null);
        }
    }

    @Override public Lease acquire(String model, int inputBytes, int maxTokens, long deadline, BooleanSupplier cancelled)
            throws InterruptedException {
        checkCancelled(cancelled);
        if (deadline - System.nanoTime() <= 0) throw reject(llm_timeout, null);
        var start = clock.instant();
        var tariff = tariffs.get(model, start, start);
        if (tariff == null) throw reject(llm_unavailable, null);
        slot(deadline, cancelled);
        boolean delivered = false;
        try {
            checkCancelled(cancelled);
            if (deadline - System.nanoTime() <= 0) throw reject(llm_timeout, null);

            // Pessimistic estimate for the local byte-level protocol + room for provider wrappers.
            BigDecimal amount = tariff.hit().max(tariff.miss()).multiply(BigDecimal.valueOf(inputBytes + 256L))
                    .add(tariff.output().multiply(BigDecimal.valueOf(maxTokens))).movePointLeft(6);
            var now = clock.instant();
            LocalDate day = LocalDate.ofInstant(now, ZoneOffset.UTC);
            try {
                if (!ledger.reserve(day, amount, ceiling)) {
                    throw reject(llm_budget_exhausted, ceilSeconds(Duration.between(now,
                            day.plusDays(1).atStartOfDay().toInstant(ZoneOffset.UTC))));
                }
            } catch (DataAccessException | TransactionException e) {
                throw reject(llm_unavailable, null); // fail closed; an ambiguous commit remains charged
            }
            delivered = true;
            return (sent, usage) -> {
                boolean interrupted = Thread.interrupted();
                try {
                    BigDecimal measured = sent ? usage.cost(tariff.hit(), tariff.miss(), tariff.output()) : BigDecimal.ZERO;
                    if (measured != null) ledger.reconcile(day, measured.subtract(amount));
                } catch (DataAccessException | TransactionException e) {
                    meters.counter(METRIC + "budget_reconciliation_failures").increment();
                } finally {
                    release();
                    if (interrupted) Thread.currentThread().interrupt();
                }
            };
        } finally {
            if (!delivered) release();
        }
    }

    private void slot(long deadline, BooleanSupplier cancelled) throws InterruptedException {
        synchronized (slots) {
            checkCancelled(cancelled);
            if (waiters.isEmpty() && active.get() < maxInFlight) {
                active.incrementAndGet();
                return;
            }
            if (waiters.size() >= maxQueue) throw reject(llm_busy, 1);
            Object ticket = new Object();
            waiters.addLast(ticket);
            queued.incrementAndGet();
            try {
                long end = Math.min(deadline, System.nanoTime() + queueNanos);
                while (true) {
                    checkCancelled(cancelled);
                    long remaining = end - System.nanoTime();
                    if (remaining <= 0) throw deadline - System.nanoTime() <= 0
                            ? reject(llm_timeout, null) : reject(llm_busy, 1);
                    if (waiters.peekFirst() == ticket && active.get() < maxInFlight) {
                        active.incrementAndGet();
                        return;
                    }
                    TimeUnit.NANOSECONDS.timedWait(slots, Math.min(remaining, POLL_NS));
                }
            } finally {
                waiters.remove(ticket);
                queued.decrementAndGet();
                slots.notifyAll();
            }
        }
    }

    @Override public int maxAttempts() { return attempts; }
    LlmRejection busy() { return reject(llm_busy, 1); }
    @Override public long attemptTimeoutNanos() { return attemptNanos; }
    @Override public long callTimeoutNanos() { return callNanos; }
    @Override public long retryBaseNanos() { return retryNanos; }

    private void release() {
        synchronized (slots) {
            active.decrementAndGet();
            slots.notifyAll();
        }
    }

    private double remaining() {
        try { return ceiling.subtract(ledger.charged(LocalDate.now(clock.withZone(ZoneOffset.UTC))))
                .max(BigDecimal.ZERO).doubleValue(); }
        catch (DataAccessException | TransactionException e) { return Double.NaN; }
    }

    private LlmRejection reject(LlmRejection.Reason reason, Integer retryAfter) {
        meters.counter(METRIC + "admission_rejections", "reason", reason.name()).increment();
        return new LlmRejection(reason, retryAfter);
    }

    private static void checkCancelled(BooleanSupplier cancelled) {
        if (Thread.currentThread().isInterrupted() || cancelled.getAsBoolean()) throw new CancellationException();
    }

    private static int ceilSeconds(Duration duration) {
        return Math.max(1, Math.toIntExact(duration.getSeconds() + (duration.getNano() == 0 ? 0 : 1)));
    }

    private static int setting(Environment env, String suffix, int defaultValue, int min, int max) {
        String key = "BRAIN_LLM_" + suffix;
        int value = env.getProperty(key, Integer.class, defaultValue);
        if (value < min || value > max) throw new IllegalArgumentException("Invalid " + key);
        return value;
    }

    private static long ms(Environment env, String suffix, int value, int min, int max) {
        return TimeUnit.MILLISECONDS.toNanos(setting(env, suffix, value, min, max));
    }
}
