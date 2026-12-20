package brain.server;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.*;

import brain.ai.LlmRejection;
import brain.ai.LlmTelemetry;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import java.math.BigDecimal;
import java.time.Clock;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneOffset;
import java.util.concurrent.CancellationException;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import org.junit.jupiter.api.Test;
import org.springframework.mock.env.MockEnvironment;

final class LlmGuardTest {
    private static final LlmTelemetry.Usage UNKNOWN = new LlmTelemetry.Usage(null, null, null, null);
    private static final Clock CLOCK = Clock.fixed(Instant.parse("2026-12-19T13:00:00Z"), ZoneOffset.UTC);

    @Test void boundedQueueRejectsFifthAndReleasesCancelledOrExpiredWaiters() throws Exception {
        LlmLedger ledger = mock(LlmLedger.class);
        when(ledger.reserve(any(), any(), any())).thenReturn(true);
        var meters = new SimpleMeterRegistry();
        var guard = new LlmGuard(ledger, meters, settings().withProperty("BRAIN_LLM_QUEUE_WAIT_MS", "500"), CLOCK);
        var threadCancelled = new AtomicBoolean();
        var deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(5);
        var first = guard.acquire("deepseek-chat", 100, 100, deadline, () -> false);
        var second = guard.acquire("deepseek-chat", 100, 100, deadline, () -> false);
        try (var pool = Executors.newVirtualThreadPerTaskExecutor()) {
            var cancelled = pool.submit(() -> guard.acquire("deepseek-chat", 100, 100, deadline, threadCancelled::get));
            var timedOut = pool.submit(() -> guard.acquire("deepseek-chat", 100, 100, deadline, () -> false));
            long wait = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(350);
            while (meters.get("second_brain_llm_queued").gauge().value() != 2 && System.nanoTime() < wait) Thread.sleep(2);
            assertEquals(2.0, meters.get("second_brain_llm_queued").gauge().value());
            assertEquals(LlmRejection.Reason.llm_busy, assertThrows(LlmRejection.class,
                    () -> guard.acquire("deepseek-chat", 100, 100, deadline, () -> false)).reason());
            threadCancelled.set(true);
            assertInstanceOf(CancellationException.class, assertThrows(ExecutionException.class,
                    () -> cancelled.get(1, TimeUnit.SECONDS)).getCause());
            var timeout = assertInstanceOf(LlmRejection.class, assertThrows(ExecutionException.class,
                    () -> timedOut.get(1, TimeUnit.SECONDS)).getCause());
            assertEquals(LlmRejection.Reason.llm_busy, timeout.reason());
        } finally {
            first.settle(false, UNKNOWN);
            second.settle(true, UNKNOWN);
        }
        assertEquals(0.0, meters.get("second_brain_llm_queued").gauge().value());
        assertEquals(0.0, meters.get("second_brain_llm_in_flight").gauge().value());
        verify(ledger, times(2)).reserve(any(), any(), any());
        verify(ledger).reconcile(LocalDate.of(2026, 12, 19), new BigDecimal("-0.001468"));
        guard.acquire("deepseek-chat", 100, 100, deadline, () -> false).settle(true, UNKNOWN);
    }

    @Test void noEgressOnBudgetExhaustionOrMissingTariff() {
        var ledger = mock(LlmLedger.class);
        var meters = new SimpleMeterRegistry();
        var guard = new LlmGuard(ledger, meters, settings(), CLOCK);
        long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(5);
        var budget = assertThrows(LlmRejection.class, () -> guard.acquire("deepseek-chat", 100, 100, deadline, () -> false));
        assertEquals(LlmRejection.Reason.llm_budget_exhausted, budget.reason());
        assertEquals(39600, budget.retryAfterSeconds());
        assertEquals(LlmRejection.Reason.llm_unavailable, assertThrows(LlmRejection.class,
                () -> guard.acquire("unpriced", 100, 100, deadline, () -> false)).reason());
        assertEquals(0.0, meters.get("second_brain_llm_in_flight").gauge().value());
        verify(ledger).reserve(any(), any(), any());
        verify(ledger, never()).reconcile(any(), any());
    }

    @Test void productionFlashUsesOfficialTariffOnlyForOfficialEndpoint() {
        var env = new MockEnvironment().withProperty("BRAIN_DEEPSEEK_BASE_URL", "https://api.deepseek.com")
                .withProperty("BRAIN_DEEPSEEK_MODEL", "deepseek-flash");
        var now = CLOCK.instant();
        var prices = new LlmTariffs(env);
        assertEquals(new BigDecimal("0.15"), prices.get("deepseek-flash", now, now).miss());
        env.withProperty("BRAIN_DEEPSEEK_BASE_URL", "https://example.test");
        assertNull(new LlmTariffs(env).get("deepseek-flash", now, now));
    }

    @Test void optionalModelCannotUsePrimaryTariff() {
        assertNull(new LlmTariffs(settings()).get("deepseek-flash", CLOCK.instant(), CLOCK.instant()));
        assertThrows(IllegalArgumentException.class,
                () -> new LlmTariffs(settings().withProperty("BRAIN_DEEPSEEK_SIMPLE_MODEL", "deepseek-flash")));
        assertThrows(IllegalArgumentException.class,
                () -> new LlmTariffs(settings().withProperty("BRAIN_DEEPSEEK_SIMPLE_MODEL", "deepseek-chat")));
    }

    @Test void simpleModelReservesAtItsOwnRatesBeforeEgress() throws Exception {
        var ledger = mock(LlmLedger.class);
        when(ledger.reserve(any(), any(), any())).thenReturn(true);
        var environment = settings().withProperty("BRAIN_DEEPSEEK_SIMPLE_MODEL", "deepseek-flash")
                .withProperty("BRAIN_LLM_SIMPLE_TARIFF_VERSION", "synthetic-simple-v1")
                .withProperty("BRAIN_LLM_SIMPLE_INPUT_HIT_USD_PER_MTOK", "0.25")
                .withProperty("BRAIN_LLM_SIMPLE_INPUT_MISS_USD_PER_MTOK", "1")
                .withProperty("BRAIN_LLM_SIMPLE_OUTPUT_USD_PER_MTOK", "2");
        var guard = new LlmGuard(ledger, new SimpleMeterRegistry(), environment, CLOCK);
        var lease = guard.acquire("deepseek-flash", 100, 100, System.nanoTime() + TimeUnit.SECONDS.toNanos(2), () -> false);
        verify(ledger).reserve(LocalDate.of(2026, 12, 19), new BigDecimal("0.000556"), new BigDecimal("0.10"));
        lease.settle(true, UNKNOWN);
        verify(ledger, never()).reconcile(any(), any());
    }

    private static MockEnvironment settings() {
        return new MockEnvironment().withProperty("BRAIN_LLM_TARIFF_VERSION", "synthetic-test")
                .withProperty("BRAIN_LLM_INPUT_HIT_USD_PER_MTOK", "1")
                .withProperty("BRAIN_LLM_INPUT_MISS_USD_PER_MTOK", "3")
                .withProperty("BRAIN_LLM_OUTPUT_USD_PER_MTOK", "4");
    }
}
