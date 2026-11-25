package com.ilyalivingstone.aiadvent.day18.scheduler;

import java.time.Duration;
import java.time.Instant;
import java.util.Locale;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** Разбор периода вида {@code 15m}, {@code 1h}, {@code 24h}, {@code 7d} или ISO-8601 {@code PT1H}. */
public final class TimePeriods {

    private static final Pattern SHORT = Pattern.compile("^\\s*(\\d+)\\s*([smhd])\\s*$",
            Pattern.CASE_INSENSITIVE);

    private TimePeriods() {
    }

    public static Duration parse(String value) {
        if (value == null || value.isBlank()) {
            return null;
        }
        String text = value.strip();
        Matcher matcher = SHORT.matcher(text);
        if (matcher.matches()) {
            long amount = Long.parseLong(matcher.group(1));
            return switch (matcher.group(2).toLowerCase(Locale.ROOT)) {
                case "s" -> Duration.ofSeconds(amount);
                case "m" -> Duration.ofMinutes(amount);
                case "h" -> Duration.ofHours(amount);
                case "d" -> Duration.ofDays(amount);
                default -> throw new SchedulerValidationException("Неизвестная единица периода: " + value);
            };
        }
        try {
            return Duration.parse(text.toUpperCase(Locale.ROOT));
        } catch (RuntimeException error) {
            throw new SchedulerValidationException(
                    "Не удалось разобрать period: " + value + ". Ожидается 15m, 1h, 24h, 7d или PT1H");
        }
    }

    public static Instant resolveFrom(String period, Instant from, Instant now) {
        if (from != null) {
            return from;
        }
        Duration duration = parse(period);
        return duration == null ? null : (now == null ? Instant.now() : now).minus(duration);
    }
}
