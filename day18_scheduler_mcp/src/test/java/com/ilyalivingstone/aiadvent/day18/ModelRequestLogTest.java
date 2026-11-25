package com.ilyalivingstone.aiadvent.day18;

import static org.assertj.core.api.Assertions.assertThat;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import tools.jackson.databind.json.JsonMapper;

class ModelRequestLogTest {

    private final JsonMapper jsonMapper = JsonMapper.builder().build();

    @TempDir
    Path tempDir;

    @Test
    void capturesActualRequestAndMasksSecrets() throws Exception {
        Path file = tempDir.resolve("model-requests.jsonl");
        ModelRequestLog log = new ModelRequestLog(jsonMapper, true, file.toString(), 10);
        Map<String, Object> body = requestBody();

        ModelRequestLog.ModelRequestView view = log.capture("session-1", 2,
                jsonMapper.writeValueAsString(body));

        assertThat(view.id()).startsWith("req-");
        assertThat(view.sessionId()).isEqualTo("session-1");
        assertThat(view.round()).isEqualTo(2);
        assertThat(view.model()).isEqualTo("deepseek-flash");
        assertThat(view.toolCount()).isEqualTo(1);
        assertThat(view.messageCount()).isEqualTo(2);
        assertThat(view.redacted()).isTrue();
        assertThat(view.secretsFound()).isTrue();
        assertThat(view.request()).containsEntry("max_tokens", 8000);
        assertThat(view.request()).containsKey("tools");

        String serialized = jsonMapper.writeValueAsString(view.request());
        assertThat(serialized)
                .doesNotContain("sk-supersecret123")
                .doesNotContain("Bearer abcdef123456")
                .doesNotContain("supersecretapikey")
                .contains("***REDACTED***")
                .contains("обычный текст запроса")
                .contains("mcp__scheduler__get_periodic_data");

        String fileContent = Files.readString(file);
        assertThat(fileContent)
                .doesNotContain("sk-supersecret123")
                .doesNotContain("Bearer abcdef123456")
                .doesNotContain("supersecretapikey")
                .contains("***REDACTED***")
                .contains("обычный текст запроса");
    }

    @Test
    void masksKeyBasedSecretsIncludingNestedObjects() {
        Map<String, Object> body = new LinkedHashMap<>(Map.of(
                "model", "deepseek-flash",
                "messages", List.of(Map.of("role", "user",
                        "content", "api_key=abcdef123456 и токен Authorization: Bearer zzzzzzzz")),
                "api_key", "plain-secret-value",
                "authorization", "Bearer nested-secret-token",
                "metadata", Map.of("access_token", "nested-token-value", "user", "Иван")
        ));

        ModelRequestLog log = new ModelRequestLog(jsonMapper, false, "", 10);
        ModelRequestLog.ModelRequestView view = log.capture("s", 1, jsonMapper.writeValueAsString(body));

        String serialized = jsonMapper.writeValueAsString(view.request());
        assertThat(serialized)
                .doesNotContain("plain-secret-value")
                .doesNotContain("nested-secret-token")
                .doesNotContain("nested-token-value")
                .doesNotContain("abcdef123456")
                .doesNotContain("zzzzzzzz")
                .contains("Иван")
                .contains("deepseek-flash");
    }

    @Test
    void keepsBoundedHistoryAndFiltersBySession() {
        ModelRequestLog log = new ModelRequestLog(jsonMapper, true, "", 2);
        log.capture("a", 1, "{\"model\":\"m\",\"messages\":[]}");
        log.capture("b", 1, "{\"model\":\"m\",\"messages\":[]}");
        log.capture("a", 2, "{\"model\":\"m\",\"messages\":[]}");

        assertThat(log.size()).isEqualTo(2);
        assertThat(log.list("a", 10)).hasSize(1)
                .singleElement().satisfies(summary -> {
                    assertThat(summary.sessionId()).isEqualTo("a");
                    assertThat(summary.round()).isEqualTo(2);
                });
        assertThat(log.list(null, 10)).hasSize(2);
    }

    @Test
    void redactsStandaloneSecretPatterns() {
        assertThat(SecretRedactor.redactText("key sk-abcdef123456 here"))
                .doesNotContain("sk-abcdef123456").contains(SecretRedactor.MASK);
        assertThat(SecretRedactor.redactText("Authorization: Bearer abcdefghijkl"))
                .doesNotContain("abcdefghijkl").contains(SecretRedactor.MASK);
        assertThat(SecretRedactor.redactUrl("https://user:pass@example.com/mcp?api_key=secret123"))
                .doesNotContain("pass").doesNotContain("secret123")
                .contains(SecretRedactor.MASK);
        assertThat(SecretRedactor.redactText("max_tokens=8000 total_tokens=1200"))
                .isEqualTo("max_tokens=8000 total_tokens=1200");
    }

    private Map<String, Object> requestBody() {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("model", "deepseek-flash");
        body.put("messages", List.of(
                Map.of("role", "system", "content", "Ты агент. api_key=supersecretapikey"),
                Map.of("role", "user", "content", "обычный текст запроса; key sk-supersecret123 и Bearer abcdef123456")
        ));
        body.put("tools", List.of(Map.of(
                "type", "function",
                "function", Map.of(
                        "name", "mcp__scheduler__get_periodic_data",
                        "description", "Читает файл",
                        "parameters", Map.of("type", "object",
                                "properties", Map.of("path", Map.of("type", "string")),
                                "required", List.of("path"))
                )
        )));
        body.put("tool_choice", "auto");
        body.put("temperature", 0);
        body.put("max_tokens", 8000);
        return body;
    }
}
