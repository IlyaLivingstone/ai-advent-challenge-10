package com.ilyalivingstone.aiadvent.day22.llm;

import java.io.IOException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.Map;

/**
 * JDK {@link HttpClient} implementation of {@link LlmTransport}. No request
 * or response content is logged; the token exists only in the in-memory
 * header map.
 */
public final class HttpLlmTransport implements LlmTransport {

    private static final Duration CONNECT_TIMEOUT = Duration.ofSeconds(20);

    private final HttpClient client;

    public HttpLlmTransport() {
        this(HttpClient.newBuilder()
                .connectTimeout(CONNECT_TIMEOUT)
                .followRedirects(HttpClient.Redirect.NEVER)
                .build());
    }

    HttpLlmTransport(HttpClient client) {
        this.client = client;
    }

    @Override
    public TransportResponse post(URI endpoint, Map<String, String> headers, String jsonBody, Duration timeout)
            throws IOException {
        HttpRequest.Builder builder = HttpRequest.newBuilder(endpoint)
                .timeout(timeout)
                .header("Content-Type", "application/json; charset=utf-8")
                .header("Accept", "application/json")
                .POST(HttpRequest.BodyPublishers.ofString(jsonBody, StandardCharsets.UTF_8));
        if (headers != null) {
            headers.forEach((name, value) -> {
                if (name != null && value != null) {
                    builder.header(name, value);
                }
            });
        }
        try {
            HttpResponse<String> response = client.send(builder.build(),
                    HttpResponse.BodyHandlers.ofString(StandardCharsets.UTF_8));
            String requestId = response.headers().firstValue("x-request-id").orElse(null);
            return new TransportResponse(response.statusCode(), response.body(), requestId);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new IOException("HTTP request interrupted", e);
        }
    }
}
