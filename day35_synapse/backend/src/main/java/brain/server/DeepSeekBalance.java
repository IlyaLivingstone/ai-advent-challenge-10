package brain.server;

import com.fasterxml.jackson.databind.DeserializationFeature;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.io.IOException;
import java.math.BigDecimal;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.Duration;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

@Component
class DeepSeekBalance {
    private static final String ORIGIN = "https://api.deepseek.com";
    static final Set<String> OFFICIAL = Set.of(ORIGIN, ORIGIN + "/", ORIGIN + "/v1", ORIGIN + "/v1/");
    private static final ObjectMapper JSON = new ObjectMapper()
            .enable(DeserializationFeature.FAIL_ON_READING_DUP_TREE_KEY, DeserializationFeature.FAIL_ON_TRAILING_TOKENS);
    private final String key;

    DeepSeekBalance(@Value("${BRAIN_DEEPSEEK_BASE_URL:https://api.deepseek.com}") String base,
                    @Value("${DEEPSEEK_API_KEY:}") String key) {
        this.key = OFFICIAL.contains(base) && key.matches("[!-~]{1,512}") ? key : null;
    }

    byte[] scope() {
        if (key == null) throw ApiFailure.unavailable();
        try {
            return MessageDigest.getInstance("SHA-256").digest(key.getBytes(StandardCharsets.US_ASCII));
        } catch (NoSuchAlgorithmException impossible) { throw new IllegalStateException(impossible); }
    }

    HttpRequest request() {
        if (key == null) throw ApiFailure.unavailable();
        // Never construct the target from an OpenAI-compatible provider's configuration.
        return HttpRequest.newBuilder(URI.create(ORIGIN + "/user/balance"))
                .header("Authorization", "Bearer " + key).header("Accept", "application/json")
                .timeout(Duration.ofSeconds(3)).GET().build();
    }

    Map<String, BigDecimal> fetch() {
        var request = request();
        var future = Client.HTTP.sendAsync(request, HttpResponse.BodyHandlers.ofByteArray());
        try {
            var response = future.get(3500, TimeUnit.MILLISECONDS);
            return parse(response.statusCode(), response.body());
        } catch (InterruptedException interrupted) {
            Thread.currentThread().interrupt();
            throw ApiFailure.unavailable();
        } catch (ExecutionException | TimeoutException failed) {
            throw ApiFailure.unavailable();
        } finally { future.cancel(true); }
    }

    private static class Client {
        static final HttpClient HTTP = HttpClient.newBuilder().followRedirects(HttpClient.Redirect.NEVER)
                .connectTimeout(Duration.ofSeconds(2)).build();
    }

    static Map<String, BigDecimal> parse(int status, byte[] body) {
        if (status != 200 || body.length > 16384) throw ApiFailure.unavailable();
        try {
            var infos = JSON.readTree(body).path("balance_infos");
            if (!infos.isArray() || infos.isEmpty()) throw ApiFailure.unavailable();
            var result = new LinkedHashMap<String, BigDecimal>();
            for (var info : infos) {
                var currency = info.path("currency").asText();
                var total = info.path("total_balance");
                if (!(currency.equals("USD") || currency.equals("CNY")) || result.containsKey(currency)
                        || !total.isTextual() || !total.textValue().matches("-?[0-9]{1,24}(\\.[0-9]{1,24})?")) {
                    throw ApiFailure.unavailable();
                }
                result.put(currency, new BigDecimal(total.textValue()));
            }
            return result;
        } catch (IOException invalid) { throw ApiFailure.unavailable(); }
    }
}
