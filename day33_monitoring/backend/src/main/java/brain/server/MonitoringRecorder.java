package brain.server;

import brain.ai.LlmTelemetry;
import io.micrometer.core.instrument.MeterRegistry;
import io.micrometer.core.instrument.Timer;
import jakarta.annotation.PreDestroy;
import java.math.BigDecimal;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneOffset;
import java.util.Set;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

@Component
final class MonitoringRecorder implements LlmTelemetry.Sink {
    private static final String PREFIX = "second_brain_";
    private static final Set<String> METRIC_MODELS = Set.of("deepseek-chat", "deepseek-reasoner");
    private static final Duration[] BOUNDS = {Duration.ofMillis(250), Duration.ofMillis(500),
            Duration.ofSeconds(1), Duration.ofSeconds(2), Duration.ofSeconds(5), Duration.ofSeconds(10),
            Duration.ofSeconds(15), Duration.ofSeconds(25)};
    private final MeterRegistry meters;
    private final JdbcTemplate writer;
    private final ThreadPoolExecutor queue = new ThreadPoolExecutor(1, 1, 0, TimeUnit.SECONDS,
            new ArrayBlockingQueue<>(512), Thread.ofPlatform().daemon().name("monitoring-writer").factory());
    private final Tariff override;
    private final boolean automatic;
    private final int retentionDays;

    MonitoringRecorder(JdbcTemplate jdbc, MeterRegistry meters,
                       @Value("${BRAIN_MONITOR_RETENTION_DAYS:30}") int retentionDays,
                       @Value("${BRAIN_DEEPSEEK_BASE_URL:https://api.deepseek.com}") String base,
                       @Value("${BRAIN_DEEPSEEK_MODEL:deepseek-chat}") String pricedModel,
                       @Value("${BRAIN_LLM_TARIFF_VERSION:}") String version,
                       @Value("${BRAIN_LLM_INPUT_HIT_USD_PER_MTOK:}") String hit,
                       @Value("${BRAIN_LLM_INPUT_MISS_USD_PER_MTOK:}") String miss,
                       @Value("${BRAIN_LLM_OUTPUT_USD_PER_MTOK:}") String output) {
        this.writer = new JdbcTemplate(jdbc.getDataSource());
        writer.setQueryTimeout(3);
        this.meters = meters;
        this.retentionDays = retentionDays > 0 ? retentionDays : 30;
        this.override = Tariff.parse(pricedModel, version, hit, miss, output);
        this.automatic = DeepSeekBalance.OFFICIAL.contains(base) && version.isEmpty()
                && hit.isEmpty() && miss.isEmpty() && output.isEmpty();
        meters.counter(PREFIX + "monitoring_persistence_failures");
    }

    @Override public void attempt(LlmTelemetry.Attempt event) {
        attempt(event, null);
    }

    @Override public void attempt(LlmTelemetry.Attempt event, String reportedModel) {
        var usage = event.usage();
        String billedModel = automatic ? (reportedModel != null ? reportedModel : event.model()).toLowerCase(java.util.Locale.ROOT) : event.model();
        var tariff = automatic ? Tariff.provider(billedModel, event.startedAt(), event.finishedAt()) : override;
        var cost = tariff == null || !tariff.model().equals(billedModel) ? null : usage.cost(tariff.hit(), tariff.miss(), tariff.output());
        submit(() -> writer.update("""
                INSERT INTO llm_attempt (request_id,call_id,turn_id,retry_count,started_at,finished_at,duration_ms,
                    model,operation,status,http_status,error_type,input_tokens,output_tokens,cache_hit_tokens,
                    cache_miss_tokens,cost_usd,tariff_version,error_detail,size_limit_kind,observed_size,size_limit)
                VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
                """, event.requestId(), event.callId(), event.turnId(), event.retryCount(),
                event.startedAt().atOffset(ZoneOffset.UTC), event.finishedAt().atOffset(ZoneOffset.UTC), event.durationMs(),
                event.model(), event.operation(), event.status().name(), event.httpStatus(),
                event.errorType() == null ? null : event.errorType().name(), usage.input(), usage.output(), usage.cacheHit(),
                usage.cacheMiss(), cost, cost == null ? null : tariff.version(), event.errorDetail(),
                event.sizeLimitKind(), event.observedSize(), event.sizeLimit()));

        String model = METRIC_MODELS.contains(event.model()) ? event.model() : "other";
        meters.counter(PREFIX + "llm_attempts", "model", model, "operation", event.operation(), "status", event.status().name(),
                "error_type", event.errorType() == null ? "none" : event.errorType().name()).increment();
        Timer.builder(PREFIX + "llm_duration").tags("model", model, "operation", event.operation(), "status", event.status().name())
                .serviceLevelObjectives(BOUNDS).register(meters).record(event.durationMs(), TimeUnit.MILLISECONDS);
        tokens(model, "input", usage.input());
        tokens(model, "output", usage.output());
        tokens(model, "cache_hit", usage.cacheHit());
        tokens(model, "cache_miss", usage.cacheMiss());
        if (cost != null) {
            meters.counter(PREFIX + "llm_cost_usd", "model", model).increment(cost.doubleValue());
            meters.counter(PREFIX + "llm_cost_known", "model", model).increment();
        }
        if (event.retryCount() > 0) meters.counter(PREFIX + "llm_retries", "model", model, "operation", event.operation()).increment();
    }

    @Override public void tool(LlmTelemetry.ToolExecution event) {
        submit(() -> writer.update("""
                INSERT INTO llm_tool_execution (request_id,turn_id,finished_at,tool,status) VALUES (?,?,?,?,?)
                """, event.requestId(), event.turnId(), event.finishedAt().atOffset(ZoneOffset.UTC), event.tool().name(), event.status().name()));
        meters.counter(PREFIX + "agent_tool_executions", "tool", event.tool().name(), "status", event.status().name()).increment();
    }

    @Scheduled(fixedDelay = 60000, initialDelay = 60000)
    void expire() {
        var cutoff = Instant.now().minus(Duration.ofDays(retentionDays)).atOffset(ZoneOffset.UTC);
        submit(() -> writer.update("""
                DELETE FROM llm_attempt WHERE request_id IN (
                    SELECT request_id FROM llm_attempt WHERE started_at < ? ORDER BY started_at LIMIT 2000 FOR UPDATE SKIP LOCKED)
                """, cutoff));
    }

    @PreDestroy void close() {
        queue.shutdown();
        try {
            if (!queue.awaitTermination(2, TimeUnit.SECONDS)) dropped(queue.shutdownNow().size());
        } catch (InterruptedException interrupted) {
            dropped(queue.shutdownNow().size());
            Thread.currentThread().interrupt();
        }
    }

    private void tokens(String model, String kind, Long count) {
        if (count != null) meters.counter(PREFIX + "llm_tokens", "model", model, "kind", kind).increment(count);
    }

    private void submit(Runnable write) {
        try {
            queue.execute(() -> {
                try { write.run(); }
                catch (RuntimeException unavailable) { dropped(1); }
            });
        } catch (RejectedExecutionException full) { dropped(1); }
    }

    private void dropped(int count) { meters.counter(PREFIX + "monitoring_persistence_failures").increment(count); }

    record Tariff(String model, String version, BigDecimal hit, BigDecimal miss, BigDecimal output) {
        // https://api-docs.deepseek.com/quick_start/pricing (2026-12-18). Never reprice past rows.
        private static final Instant FROM = Instant.parse("2026-12-18T00:00:00Z");
        private static final Instant UNTIL = Instant.parse("2028-01-01T00:00:00Z");
        static Tariff provider(String model, Instant start, Instant end) {
            boolean peak = peak(start);
            if (start.isBefore(FROM) || end.isBefore(start) || !end.isBefore(UNTIL)
                    || Duration.between(start,end).toHours() >= 2 || peak != peak(end)) return null;
            var version = "ds-20261218-" + model + (peak ? "-peak" : "-offpeak");
            return switch (model) {
                case "deepseek-flash", "deepseek-v4-flash", "deepseek-v4-flash-vision-exp", "deepseek-v4.1-flash-1214" -> peak
                        ? parse(model, version, "0.006", "0.30", "1.20") : parse(model, version, "0.003", "0.15", "0.60");
                case "deepseek-v4-pro", "deepseek-v4-pro-0813" -> peak
                        ? parse(model, version, "0.044", "1.32", "3.96") : parse(model, version, "0.022", "0.66", "1.98");
                default -> null;
            };
        }

        private static boolean peak(Instant time) {
            var utc = time.atOffset(ZoneOffset.UTC);
            int h = utc.getHour();
            return ((h >= 1 && h < 4) || (h >= 6 && h < 10)) && utc.getDayOfWeek().getValue() <= 5
                    && !holiday(utc.toLocalDate());
        }

        // State Council schedule: https://www.gov.cn/zhengce/content/202611/content_7085101.htm
        private static boolean holiday(LocalDate date) {
            if (date.getYear() != 2027) return false;
            int d = date.getDayOfMonth();
            return switch (date.getMonthValue()) {
                case 1 -> d <= 3;
                case 2 -> d >= 5 && d <= 13;
                case 4 -> d >= 3 && d <= 5;
                case 5 -> d <= 5;
                case 6 -> d == 9;
                case 9 -> d == 15;
                case 10 -> d <= 7;
                default -> false;
            };
        }

        static Tariff parse(String model, String version, String hit, String miss, String output) {
            if (!version.matches("[a-zA-Z0-9][a-zA-Z0-9_.-]{0,79}") || model.isBlank()) return null;
            try { return new Tariff(LlmTelemetry.safeModel(model), version, price(hit), price(miss), price(output)); }
            catch (IllegalArgumentException invalid) { return null; }
        }

        private static BigDecimal price(String value) {
            if (!value.matches("[0-9]{1,9}(\\.[0-9]{1,12})?")) throw new IllegalArgumentException();
            return new BigDecimal(value);
        }
    }
}
