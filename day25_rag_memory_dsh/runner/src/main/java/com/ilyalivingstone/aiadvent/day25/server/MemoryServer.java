package com.ilyalivingstone.aiadvent.day25.server;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.ilyalivingstone.aiadvent.day25.service.MemoryRetrievalService;
import com.ilyalivingstone.aiadvent.day25.service.RequestException;
import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;

import java.io.IOException;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.List;
import java.util.Objects;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Постоянный loopback HTTP-сервис Day 25 над уже открытыми индексами.
 *
 * <p>Дорогая часть — Lucene, проверка целостности и bge-m3 — выполняется один
 * раз при старте. Маршруты: {@code GET /health} (без token),
 * {@code POST /search} (без текста), {@code POST /context} (текст для агента),
 * {@code POST /compare} (raw vs restored без текста). Сервер слушает только
 * {@code 127.0.0.1} и требует {@code X-Memory-Token} на POST.</p>
 */
public final class MemoryServer implements AutoCloseable {

    public static final String READY_PREFIX = "MEMORY_SERVICE_READY ";
    public static final String TOKEN_HEADER = "X-Memory-Token";
    public static final int MAX_BODY_BYTES = 1024 * 1024;

    private final MemoryRetrievalService service;
    private final String token;
    private final HttpServer server;
    private final ExecutorService executor;
    private final CountDownLatch stopped = new CountDownLatch(1);
    private volatile boolean closed;

    public MemoryServer(MemoryRetrievalService service, String token) throws IOException {
        this(service, token, 0);
    }

    public MemoryServer(MemoryRetrievalService service, String token, int port) throws IOException {
        this.service = Objects.requireNonNull(service, "service");
        if (token == null || token.isBlank()) {
            throw new IllegalArgumentException("serve: пустой token");
        }
        if (port < 0 || port > 65_535) {
            throw new IllegalArgumentException("serve: port должен быть в диапазоне 0..65535");
        }
        this.token = token;
        this.server = HttpServer.create(new InetSocketAddress("127.0.0.1", port), 0);
        this.executor = Executors.newVirtualThreadPerTaskExecutor();
        this.server.setExecutor(executor);
        this.server.createContext("/health", this::handleHealth);
        this.server.createContext("/search", exchange -> handlePost(exchange, "/search",
                body -> Json.search(service.search(body))));
        this.server.createContext("/context", exchange -> handlePost(exchange, "/context",
                body -> Json.context(service.context(body))));
        this.server.createContext("/compare", exchange -> handlePost(exchange, "/compare",
                body -> Json.compare(service.compare(body))));
        this.server.createContext("/", this::handleNotFound);
    }

    /** Запускает сервер и возвращает фактический порт. */
    public int start() {
        server.start();
        return server.getAddress().getPort();
    }

    public int port() {
        return server.getAddress().getPort();
    }

    public void awaitStopped() throws InterruptedException {
        stopped.await();
    }

    public URI baseUri() {
        return URI.create("http://127.0.0.1:" + port());
    }

    private void handleHealth(HttpExchange exchange) throws IOException {
        try {
            if (!"/health".equals(exchange.getRequestURI().getPath())) {
                sendError(exchange, 404, "route_not_found", "неизвестный маршрут");
                return;
            }
            if (!loopback(exchange)) {
                sendError(exchange, 403, "loopback_only", "только loopback");
                return;
            }
            if (!"GET".equalsIgnoreCase(exchange.getRequestMethod())) {
                sendError(exchange, 405, "method_not_allowed", "health: only GET", "GET");
                return;
            }
            sendJson(exchange, 200, Json.health(service));
        } catch (RuntimeException e) {
            sendError(exchange, 500, "internal", "health: " + e.getMessage());
        } finally {
            exchange.close();
        }
    }

    /** Общий путь POST: loopback, method, token, content-type, body limit, JSON. */
    private void handlePost(HttpExchange exchange, String path, Handler handler)
            throws IOException {
        try {
            if (!path.equals(exchange.getRequestURI().getPath())) {
                sendError(exchange, 404, "route_not_found", "неизвестный маршрут");
                return;
            }
            if (!loopback(exchange)) {
                sendError(exchange, 403, "loopback_only", "только loopback");
                return;
            }
            if (!"POST".equalsIgnoreCase(exchange.getRequestMethod())) {
                sendError(exchange, 405, "method_not_allowed", "only POST", "POST");
                return;
            }
            if (!tokenMatches(exchange.getRequestHeaders().getFirst(TOKEN_HEADER))) {
                sendError(exchange, 401, "unauthorized", "неверный или отсутствующий "
                        + TOKEN_HEADER);
                return;
            }
            String contentType = exchange.getRequestHeaders().getFirst("Content-Type");
            if (contentType == null
                    || !contentType.toLowerCase(java.util.Locale.ROOT)
                    .startsWith("application/json")) {
                sendError(exchange, 415, "unsupported_media_type",
                        "Content-Type должен быть application/json");
                return;
            }
            byte[] body = exchange.getRequestBody().readNBytes(MAX_BODY_BYTES + 1);
            if (body.length > MAX_BODY_BYTES) {
                sendError(exchange, 413, "body_too_large",
                        "тело запроса больше " + MAX_BODY_BYTES + " байт");
                return;
            }
            JsonNode request;
            try {
                request = Json.MAPPER.readTree(body);
            } catch (IOException e) {
                // Не эхо-цитируем тело: в нём могут быть вопросы/ответы.
                sendError(exchange, 400, "invalid_request", "invalid JSON body");
                return;
            }
            sendJson(exchange, 200, handler.handle(request));
        } catch (RequestException e) {
            sendError(exchange, e.status(), e.code(), e.getMessage());
        } catch (RuntimeException e) {
            sendError(exchange, 500, "internal", "service: " + e.getMessage());
        } finally {
            exchange.close();
        }
    }

    private void handleNotFound(HttpExchange exchange) throws IOException {
        try {
            sendError(exchange, 404, "route_not_found", "неизвестный маршрут");
        } finally {
            exchange.close();
        }
    }

    private boolean tokenMatches(String provided) {
        if (provided == null) {
            return false;
        }
        return MessageDigest.isEqual(token.getBytes(StandardCharsets.UTF_8),
                provided.getBytes(StandardCharsets.UTF_8));
    }

    private static boolean loopback(HttpExchange exchange) {
        return exchange.getRemoteAddress().getAddress().isLoopbackAddress();
    }

    private static void sendJson(HttpExchange exchange, int status, JsonNode payload)
            throws IOException {
        byte[] body = Json.MAPPER.writeValueAsBytes(payload);
        exchange.getResponseHeaders().set("Content-Type", "application/json; charset=utf-8");
        exchange.getResponseHeaders().set("Cache-Control", "no-store");
        exchange.sendResponseHeaders(status, body.length);
        try (OutputStream out = exchange.getResponseBody()) {
            out.write(body);
        }
    }

    private static void sendError(HttpExchange exchange, int status, String code, String message,
                                  String... allow) throws IOException {
        if (allow.length > 0) {
            exchange.getResponseHeaders().set("Allow", String.join(", ", List.of(allow)));
        }
        sendJson(exchange, status, Json.error(code, message));
    }

    @Override
    public void close() {
        if (closed) {
            return;
        }
        closed = true;
        stopped.countDown();
        server.stop(0);
        executor.shutdownNow();
    }

    @FunctionalInterface
    private interface Handler {
        ObjectNode handle(JsonNode body) throws RequestException;
    }
}
