package com.ilyalivingstone.aiadvent.day22.llm;

import org.junit.jupiter.api.Test;

import java.time.Duration;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

class LlmSettingsTest {

    @Test
    void defaultsMatchTheDocumentedContract() {
        LlmSettings settings = LlmSettings.defaults();

        assertEquals("https://api.deepseek.com", settings.baseUrl());
        assertEquals("https://api.deepseek.com/chat/completions", settings.chatCompletionsUrl());
        assertEquals("deepseek-chat", settings.model());
        assertEquals(0.0, settings.temperature());
        assertEquals(1024, settings.maxTokens());
        assertEquals(Duration.ofSeconds(60), settings.timeout());
        assertEquals(2, settings.maxRetries());
        assertEquals(6000, settings.contextChars());
        assertFalse(settings.hasApiKey());
    }

    @Test
    void baseUrlWithV1AndTrailingSlashesGetsExactlyOneCompletionsSuffix() {
        assertEquals("https://api.deepseek.com/v1/chat/completions",
                LlmSettings.defaults().withBaseUrl("https://api.deepseek.com/v1/").chatCompletionsUrl());
        assertEquals("https://example.test/chat/completions",
                LlmSettings.defaults().withBaseUrl("https://example.test/chat/completions").chatCompletionsUrl());
        assertThrows(IllegalArgumentException.class,
                () -> LlmSettings.defaults().withBaseUrl("ftp://example.test"));
    }

    @Test
    void environmentValuesAreParsed() throws Exception {
        LlmSettings settings = LlmSettings.fromEnv(Map.of(
                "DEEPSEEK_API_KEY", "sk-test",
                "DEEPSEEK_BASE_URL", "https://proxy.test/v1",
                "DEEPSEEK_MODEL", "deepseek-reasoner",
                "DEEPSEEK_TEMPERATURE", "0.3",
                "DEEPSEEK_MAX_TOKENS", "512",
                "DEEPSEEK_TIMEOUT_SECONDS", "15",
                "DEEPSEEK_MAX_RETRIES", "1",
                "RAG_CONTEXT_CHARS", "2000"));

        assertEquals("sk-test", settings.apiKey());
        assertEquals("https://proxy.test/v1", settings.baseUrl());
        assertEquals("deepseek-reasoner", settings.model());
        assertEquals(0.3, settings.temperature());
        assertEquals(512, settings.maxTokens());
        assertEquals(Duration.ofSeconds(15), settings.timeout());
        assertEquals(1, settings.maxRetries());
        assertEquals(2000, settings.contextChars());
    }

    @Test
    void malformedEnvironmentValueIsASafeConfigError() {
        LlmException error = assertThrows(LlmException.class,
                () -> LlmSettings.fromEnv(Map.of("DEEPSEEK_MAX_TOKENS", "many")));

        assertEquals(LlmException.Kind.CONFIG, error.kind());
        assertTrue(error.getMessage().contains("DEEPSEEK_MAX_TOKENS"));
        assertFalse(error.getMessage().contains("many"), "invalid raw value is not echoed");
    }

    @Test
    void missingKeyFailsOnlyWhenTheClientIsUsed() throws Exception {
        LlmSettings settings = LlmSettings.fromEnv(Map.of());

        assertFalse(settings.hasApiKey());
        LlmException error = assertThrows(LlmException.class, settings::requireApiKey);
        assertEquals(LlmException.Kind.CONFIG, error.kind());
        assertTrue(error.getMessage().contains("DEEPSEEK_API_KEY"));
    }

    @Test
    void apiKeyIsNeverPartOfTheErrorMessage() {
        LlmSettings settings = LlmSettings.defaults().withApiKey("sk-super-secret");

        assertTrue(settings.hasApiKey());
        assertFalse(settings.toString().contains("sk-super-secret"), "record toString is not used for secrets path");
        assertEquals("deepseek-chat", settings.withModel("deepseek-chat").model());
    }
}
