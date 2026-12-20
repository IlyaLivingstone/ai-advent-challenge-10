package brain.server;

import brain.ai.LlmTelemetry.Usage;
import brain.server.MonitoringRecorder.Tariff;
import java.time.Instant;
import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.*;

class DeepSeekTariffTest {
    private static Tariff price(String model, String time) {
        Instant at = Instant.parse(time);
        return Tariff.provider(model, at, at.plusMillis(100));
    }

    @Test void pricesUtcWindowsAndOnlyCompleteUsage() {
        var t = price("deepseek-flash", "2026-12-18T01:00:00Z");
        assertEquals("0.000002106", new Usage(4L, 1L, 1L, 3L).cost(t.hit(), t.miss(), t.output()).toPlainString());
        assertNull(new Usage(4L, 1L, null, null).cost(t.hit(), t.miss(), t.output()));
        var pro = "deepseek-v4-pro";
        assertEquals("1.98", price(pro, "2026-12-18T04:00:00Z").output().toPlainString());
        assertEquals("3.96", price(pro, "2026-12-18T06:00:00Z").output().toPlainString());
        assertEquals("1.98", price(pro, "2026-12-18T10:00:00Z").output().toPlainString());
        assertEquals("1.98", price(pro, "2026-12-19T06:00:00Z").output().toPlainString());
        assertEquals("1.98", price(pro, "2027-02-08T06:00:00Z").output().toPlainString());
    }

    @Test void neverGuessesAnAliasOrAmbiguousWindow() {
        var at = Instant.parse("2026-12-18T06:00:00Z");
        assertNull(Tariff.provider("deepseek-flash", at.minusMillis(1), at));
        assertNull(Tariff.provider("deepseek-chat", at, at));
        assertNull(price("deepseek-flash", "2028-01-01T00:00:00Z"));
        assertNull(price("deepseek-flash", "2026-12-17T00:00:00Z"));
    }
}
