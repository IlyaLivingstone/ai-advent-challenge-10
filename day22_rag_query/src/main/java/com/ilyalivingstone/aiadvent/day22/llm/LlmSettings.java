package com.ilyalivingstone.aiadvent.day22.llm;

import java.net.URI;
import java.net.URISyntaxException;
import java.time.Duration;
import java.util.Map;
import java.util.Objects;

/**
 * Provider settings for the DeepSeek-compatible endpoint. Values come from
 * the environment ({@link #fromEnv()}) and may be overridden by CLI options;
 * the API key is read only from the environment and never persisted.
 */
public record LlmSettings(
        String baseUrl,
        String apiKey,
        String model,
        double temperature,
        int maxTokens,
        Duration timeout,
        int maxRetries,
        int contextChars) {

    public static final String DEFAULT_BASE_URL = "https://api.deepseek.com";
    public static final String DEFAULT_MODEL = "deepseek-chat";
    public static final double DEFAULT_TEMPERATURE = 0.0;
    public static final int DEFAULT_MAX_TOKENS = 1024;
    public static final Duration DEFAULT_TIMEOUT = Duration.ofSeconds(60);
    public static final int DEFAULT_MAX_RETRIES = 2;
    public static final int DEFAULT_CONTEXT_CHARS = PromptBuilder.DEFAULT_MAX_CONTEXT_CHARS;

    public static final String ENV_API_KEY = "DEEPSEEK_API_KEY";
    public static final String ENV_BASE_URL = "DEEPSEEK_BASE_URL";
    public static final String ENV_MODEL = "DEEPSEEK_MODEL";
    public static final String ENV_TEMPERATURE = "DEEPSEEK_TEMPERATURE";
    public static final String ENV_MAX_TOKENS = "DEEPSEEK_MAX_TOKENS";
    public static final String ENV_TIMEOUT_SECONDS = "DEEPSEEK_TIMEOUT_SECONDS";
    public static final String ENV_MAX_RETRIES = "DEEPSEEK_MAX_RETRIES";
    public static final String ENV_CONTEXT_CHARS = "RAG_CONTEXT_CHARS";

    public LlmSettings {
        baseUrl = normalizeBaseUrl(baseUrl);
        apiKey = apiKey == null ? "" : apiKey;
        model = requireNonBlank(model, "model");
        if (!Double.isFinite(temperature) || temperature < 0.0 || temperature > 2.0) {
            throw new IllegalArgumentException("temperature must be within 0..2");
        }
        if (maxTokens <= 0) {
            throw new IllegalArgumentException("maxTokens must be positive");
        }
        Objects.requireNonNull(timeout, "timeout");
        if (timeout.isZero() || timeout.isNegative()) {
            throw new IllegalArgumentException("timeout must be positive");
        }
        if (maxRetries < 0 || maxRetries > 5) {
            throw new IllegalArgumentException("maxRetries must be within 0..5");
        }
        if (contextChars <= 0) {
            throw new IllegalArgumentException("contextChars must be positive");
        }
    }

    public static LlmSettings defaults() {
        return new LlmSettings(DEFAULT_BASE_URL, "", DEFAULT_MODEL, DEFAULT_TEMPERATURE,
                DEFAULT_MAX_TOKENS, DEFAULT_TIMEOUT, DEFAULT_MAX_RETRIES, DEFAULT_CONTEXT_CHARS);
    }

    /** Settings from the process environment; throws a safe config error on malformed values. */
    public static LlmSettings fromEnv() throws LlmException {
        return fromEnv(System.getenv());
    }

    /** Testable variant of {@link #fromEnv()}. */
    public static LlmSettings fromEnv(Map<String, String> env) throws LlmException {
        Objects.requireNonNull(env, "env");
        String baseUrl = value(env, ENV_BASE_URL, DEFAULT_BASE_URL);
        String apiKey = value(env, ENV_API_KEY, "");
        String model = value(env, ENV_MODEL, DEFAULT_MODEL);
        double temperature = parseDouble(env, ENV_TEMPERATURE, DEFAULT_TEMPERATURE);
        int maxTokens = parseInt(env, ENV_MAX_TOKENS, DEFAULT_MAX_TOKENS);
        int timeoutSeconds = parseInt(env, ENV_TIMEOUT_SECONDS, (int) DEFAULT_TIMEOUT.toSeconds());
        int maxRetries = parseInt(env, ENV_MAX_RETRIES, DEFAULT_MAX_RETRIES);
        int contextChars = parseInt(env, ENV_CONTEXT_CHARS, DEFAULT_CONTEXT_CHARS);
        try {
            return new LlmSettings(baseUrl, apiKey, model, temperature, maxTokens,
                    Duration.ofSeconds(timeoutSeconds), maxRetries, contextChars);
        } catch (IllegalArgumentException e) {
            throw new LlmException(LlmException.Kind.CONFIG, 0,
                    "invalid LLM settings: " + e.getMessage());
        }
    }

    public LlmSettings withApiKey(String newApiKey) {
        return new LlmSettings(baseUrl, newApiKey, model, temperature, maxTokens, timeout, maxRetries, contextChars);
    }

    public LlmSettings withModel(String newModel) {
        return new LlmSettings(baseUrl, apiKey, newModel, temperature, maxTokens, timeout, maxRetries, contextChars);
    }

    public LlmSettings withBaseUrl(String newBaseUrl) {
        return new LlmSettings(newBaseUrl, apiKey, model, temperature, maxTokens, timeout, maxRetries, contextChars);
    }

    public LlmSettings withTimeout(Duration newTimeout) {
        return new LlmSettings(baseUrl, apiKey, model, temperature, maxTokens, newTimeout, maxRetries, contextChars);
    }

    public LlmSettings withMaxRetries(int newMaxRetries) {
        return new LlmSettings(baseUrl, apiKey, model, temperature, maxTokens, timeout, newMaxRetries, contextChars);
    }

    public LlmSettings withContextChars(int newContextChars) {
        return new LlmSettings(baseUrl, apiKey, model, temperature, maxTokens, timeout, maxRetries, newContextChars);
    }

    /**
     * Returns the API key or fails with a safe {@code CONFIG} error. The key
     * value is never included in the message.
     */
    public String requireApiKey() throws LlmException {
        if (apiKey == null || apiKey.isBlank()) {
            throw new LlmException(LlmException.Kind.CONFIG, 0,
                    ENV_API_KEY + " is not set; live LLM mode needs the key in the environment "
                            + "(or use --llm fake for offline runs)");
        }
        return apiKey.trim();
    }

    /** Redacted representation: the API key never reaches logs or assertion messages. */
    @Override
    public String toString() {
        return "LlmSettings[baseUrl=" + baseUrl
                + ", apiKey=" + (hasApiKey() ? "***" : "<unset>")
                + ", model=" + model
                + ", temperature=" + temperature
                + ", maxTokens=" + maxTokens
                + ", timeout=" + timeout
                + ", maxRetries=" + maxRetries
                + ", contextChars=" + contextChars
                + ']';
    }

    public boolean hasApiKey() {
        return apiKey != null && !apiKey.isBlank();
    }

    /** Base URL with the {@code /chat/completions} suffix added exactly once. */
    public String chatCompletionsUrl() {
        String url = baseUrl;
        if (url.endsWith("/chat/completions")) {
            return url;
        }
        return url + "/chat/completions";
    }

    private static String normalizeBaseUrl(String value) {
        String url = requireNonBlank(value, "baseUrl").trim();
        while (url.endsWith("/")) {
            url = url.substring(0, url.length() - 1);
        }
        try {
            URI uri = new URI(url);
            String scheme = uri.getScheme();
            if (scheme == null
                    || !(scheme.equalsIgnoreCase("http") || scheme.equalsIgnoreCase("https"))
                    || uri.getHost() == null) {
                throw new IllegalArgumentException("baseUrl must be an absolute http(s) URL");
            }
        } catch (URISyntaxException e) {
            throw new IllegalArgumentException("baseUrl is not a valid URL", e);
        }
        return url;
    }

    private static String requireNonBlank(String value, String field) {
        if (value == null || value.isBlank()) {
            throw new IllegalArgumentException(field + " must not be blank");
        }
        return value.trim();
    }

    private static String value(Map<String, String> env, String key, String fallback) {
        String raw = env.get(key);
        return raw == null || raw.isBlank() ? fallback : raw.trim();
    }

    private static int parseInt(Map<String, String> env, String key, int fallback) throws LlmException {
        String raw = env.get(key);
        if (raw == null || raw.isBlank()) {
            return fallback;
        }
        try {
            return Integer.parseInt(raw.trim());
        } catch (NumberFormatException e) {
            throw new LlmException(LlmException.Kind.CONFIG, 0,
                    key + " must be an integer");
        }
    }

    private static double parseDouble(Map<String, String> env, String key, double fallback) throws LlmException {
        String raw = env.get(key);
        if (raw == null || raw.isBlank()) {
            return fallback;
        }
        try {
            return Double.parseDouble(raw.trim().replace(',', '.'));
        } catch (NumberFormatException e) {
            throw new LlmException(LlmException.Kind.CONFIG, 0,
                    key + " must be a number");
        }
    }
}
