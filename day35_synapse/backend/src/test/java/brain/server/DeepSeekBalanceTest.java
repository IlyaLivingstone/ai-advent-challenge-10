package brain.server;

import java.math.BigDecimal;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.*;

class DeepSeekBalanceTest {
    @Test void onlyExactOfficialOriginsCanConstructAnAuthenticatedRequest() {
        String origin = "https://api.deepseek.com";
        for (String base : List.of(origin, origin + "/", origin + "/v1", origin + "/v1/")) {
            var client = new DeepSeekBalance(base, "synthetic");
            var request = client.request();
            assertEquals("GET", request.method());
            assertEquals(origin + "/user/balance", request.uri().toString());
            assertEquals("Bearer synthetic", request.headers().firstValue("Authorization").orElseThrow());
        }
        for (String base : List.of("http://api.deepseek.com", "", origin + "@other.invalid", origin + ".example",
                origin + ":1234", origin + "/v1?secret", origin + "/../v1", "https://other.invalid")) {
            var client = new DeepSeekBalance(base, "synthetic");
            assertThrows(ApiFailure.class, client::scope);
            assertThrows(ApiFailure.class, client::request);
        }
        for (String key : List.of("", " ", "synthetic\r\nFoo: injected")) {
            assertThrows(ApiFailure.class, new DeepSeekBalance(origin, key)::request);
        }
    }

    @Test void exactCurrencyTotalsAreIndependentOfAvailabilityAndErrorsNeverBecomeZero() {
        var usd = "{\"currency\":\"USD\",\"total_balance\":\"-0.00010001\"}";
        var cny = "{\"currency\":\"CNY\",\"total_balance\":\"0.00\"}";
        String valid = "{\"is_available\":false,\"balance_infos\":[" + usd + "," + cny + "]}";
        assertEquals(Map.of("USD", new BigDecimal("-0.00010001"), "CNY", new BigDecimal("0.00")),
                DeepSeekBalance.parse(200, valid.getBytes(StandardCharsets.UTF_8)));
        for (int status : List.of(302, 401, 429, 500)) {
            assertThrows(ApiFailure.class, () -> DeepSeekBalance.parse(status, valid.getBytes(StandardCharsets.UTF_8)));
        }
        for (String bad : List.of("", "{}", "{\"balance_infos\":[]}", valid.replace("CNY", "USD"),
                valid.replace("CNY", "EUR"), valid.replace("0.00\"", "NaN\""), valid.replace("total_balance", "granted_balance"),
                valid + "{}", "{\"error\":\"sensitive-response\"}")) {
            var error = assertThrows(ApiFailure.class, () -> DeepSeekBalance.parse(200, bad.getBytes(StandardCharsets.UTF_8)));
            assertEquals(503, error.status);
            assertEquals("unavailable", error.getMessage());
            assertNull(error.getCause());
        }
    }
}
