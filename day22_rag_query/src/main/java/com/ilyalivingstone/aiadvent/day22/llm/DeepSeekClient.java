package com.ilyalivingstone.aiadvent.day22.llm;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;

import java.io.IOException;
import java.net.URI;
import java.time.Duration;
import java.util.List;
import java.util.Map;
import java.util.Objects;

/**
 * DeepSeek-compatible chat client over the JDK {@link java.net.http.HttpClient}
 * and Jackson. The endpoint is {@code POST {base}/chat/completions}; the API
 * key is read from the environment and used only in the in-memory
 * {@code Authorization} header.
 *
 * <p>The client never logs the key, the headers, the prompt or the response
 * body. Errors expose only the HTTP status, the request id (if present) and a
 * short failure kind.</p>
 */
public final class DeepSeekClient implements LlmClient {

    /** Backoff seam; tests inject a no-op sleeper. */
    @FunctionalInterface
    public interface Sleeper {
        void sleep(Duration duration) throws InterruptedException;
    }

    private static final ObjectMapper MAPPER = new ObjectMapper();

    private final LlmSettings settings;
    private final LlmTransport transport;
    private final Sleeper sleeper;
    private final URI endpoint;

    public DeepSeekClient(LlmSettings settings) {
        this(settings, new HttpLlmTransport(), Thread::sleep);
    }

    public DeepSeekClient(LlmSettings settings, LlmTransport transport, Sleeper sleeper) {
        this.settings = Objects.requireNonNull(settings, "settings");
        this.transport = Objects.requireNonNull(transport, "transport");
        this.sleeper = Objects.requireNonNull(sleeper, "sleeper");
        this.endpoint = URI.create(settings.chatCompletionsUrl());
    }

    @Override
    public LlmResponse complete(LlmRequest request) throws LlmException {
        Objects.requireNonNull(request, "request");
        String apiKey = settings.requireApiKey();
        String body = buildRequestBody(request);
        Map<String, String> headers = Map.of("Authorization", "Bearer " + apiKey);
        Duration timeout = settings.timeout();
        long started = System.nanoTime();
        for (int attempt = 0; ; attempt++) {
            try {
                TransportResponse response = transport.post(endpoint, headers, body, timeout);
                if (response.status() >= 200 && response.status() < 300) {
                    long latencyMs = Duration.ofNanos(System.nanoTime() - started).toMillis();
                    return parseResponse(response, request, latencyMs);
                }
                if (isRetryableStatus(response.status()) && attempt < settings.maxRetries()) {
                    backoff(attempt);
                    continue;
                }
                throw new LlmException(LlmException.Kind.HTTP, response.status(), response.requestId(),
                        "LLM HTTP " + response.status() + " " + statusLabel(response.status()));
            } catch (IOException e) {
                if (attempt < settings.maxRetries()) {
                    backoff(attempt);
                    continue;
                }
                throw new LlmException(LlmException.Kind.TRANSPORT, 0, null,
                        "LLM transport failed after " + (attempt + 1) + " attempt(s): "
                                + e.getClass().getSimpleName(),
                        new IOException(e.getClass().getSimpleName()));
            }
        }
    }

    private void backoff(int attempt) throws LlmException {
        Duration delay = Duration.ofSeconds(1L << Math.min(attempt, 4));
        try {
            sleeper.sleep(delay);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new LlmException(LlmException.Kind.TRANSPORT, 0, null,
                    "LLM retry interrupted during backoff");
        }
    }

    private String buildRequestBody(LlmRequest request) throws LlmException {
        ObjectNode root = MAPPER.createObjectNode();
        root.put("model", request.model());
        ArrayNode messages = root.putArray("messages");
        ObjectNode system = messages.addObject();
        system.put("role", "system");
        system.put("content", request.systemPrompt());
        ObjectNode user = messages.addObject();
        user.put("role", "user");
        user.put("content", request.userPrompt());
        root.put("temperature", request.temperature());
        root.put("max_tokens", request.maxTokens());
        root.put("stream", false);
        try {
            return MAPPER.writeValueAsString(root);
        } catch (IOException e) {
            throw new LlmException(LlmException.Kind.CONFIG, 0, null,
                    "failed to serialize the LLM request", e);
        }
    }

    private LlmResponse parseResponse(TransportResponse response, LlmRequest request, long latencyMs)
            throws LlmException {
        JsonNode root;
        try {
            root = MAPPER.readTree(response.body());
        } catch (IOException e) {
            throw new LlmException(LlmException.Kind.RESPONSE, response.status(), response.requestId(),
                    "LLM response is not valid JSON");
        }
        if (root == null || root.isMissingNode()) {
            throw new LlmException(LlmException.Kind.RESPONSE, response.status(), response.requestId(),
                    "LLM response is empty");
        }
        JsonNode choices = root.path("choices");
        if (!choices.isArray() || choices.isEmpty()) {
            throw new LlmException(LlmException.Kind.RESPONSE, response.status(), response.requestId(),
                    "LLM response has no choices");
        }
        JsonNode contentNode = choices.get(0).path("message").path("content");
        if (!contentNode.isTextual()) {
            throw new LlmException(LlmException.Kind.RESPONSE, response.status(), response.requestId(),
                    "LLM response has no textual choices[0].message.content");
        }
        String text = contentNode.asText();
        String model = textOr(root.path("model"), request.model());
        String finishReason = textOr(choices.get(0).path("finish_reason"), null);
        JsonNode usage = root.path("usage");
        Integer promptTokens = integerOrNull(usage.path("prompt_tokens"));
        Integer completionTokens = integerOrNull(usage.path("completion_tokens"));
        List<Integer> citations = Citations.extract(text);
        return new LlmResponse(text, citations, model, latencyMs, promptTokens, completionTokens, finishReason);
    }

    private static String textOr(JsonNode node, String fallback) {
        return node != null && node.isTextual() ? node.asText() : fallback;
    }

    private static Integer integerOrNull(JsonNode node) {
        return node != null && node.isIntegralNumber() ? node.asInt() : null;
    }

    private static boolean isRetryableStatus(int status) {
        return status == 429 || (status >= 500 && status <= 599);
    }

    private static String statusLabel(int status) {
        return switch (status) {
            case 400 -> "(bad request)";
            case 401 -> "(unauthorized)";
            case 403 -> "(forbidden)";
            case 404 -> "(not found)";
            case 429 -> "(rate limited)";
            default -> status >= 500 ? "(server error)" : "";
        };
    }

    @Override
    public String name() {
        return settings.model();
    }

    @Override
    public void close() {
        try {
            transport.close();
        } catch (RuntimeException ignored) {
            // Closing a client must not mask the caller's result.
        }
    }
}
