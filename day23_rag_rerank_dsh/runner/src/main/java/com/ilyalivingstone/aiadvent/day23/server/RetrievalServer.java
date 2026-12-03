package com.ilyalivingstone.aiadvent.day23.server;

import com.fasterxml.jackson.databind.JsonNode;
import com.ilyalivingstone.aiadvent.day23.matrix.BatchResult;
import com.ilyalivingstone.aiadvent.day23.matrix.MatrixService;
import com.ilyalivingstone.aiadvent.day23.matrix.RequestException;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;

import java.io.IOException;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Objects;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Постоянный loopback HTTP-сервис Day 23 над уже открытыми индексами.
 *
 * <p>Дорогая часть — Lucene, целостность индексов и bge-m3 — выполняется
 * один раз при старте. {@code POST /search} и {@code POST /batch} только
 * считают запросы; batch принимает до 10 вопросов × индексы × варианты,
 * поэтому JVM не запускается на каждый вопрос.</p>
 *
 * <p>Все ответы — JSON с {@code schema_version:1}; текст чанков
 * сериализуется только ручным {@code POST /context}. Токен проверяется для
 * {@code /search}, {@code /batch} и {@code /context}; {@code /health} открыт
 * (loopback).</p>
 */
public final class RetrievalServer implements AutoCloseable {

    public static final String READY_PREFIX = "RERANK_SERVICE_READY ";
    public static final String TOKEN_HEADER = "X-Rerank-Token";
    public static final int MAX_SEARCH_BODY_BYTES = 64 * 1024;
    public static final int MAX_CONTEXT_BODY_BYTES = 64 * 1024;
    public static final int MAX_BATCH_BODY_BYTES = 1024 * 1024;

    private final MatrixService service;
    private final String token;
    private final HttpServer server;
    private final ExecutorService executor;
    private final Object requestLock = new Object();
    private final CountDownLatch stopped = new CountDownLatch(1);
    private volatile boolean closed;

    public RetrievalServer(MatrixService service, String token) throws IOException {
        this(service, token, 0);
    }

    public RetrievalServer(MatrixService service, String token, int port) throws IOException {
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
        this.server.createContext("/search", this::handleSearch);
        this.server.createContext("/context", this::handleContext);
        this.server.createContext("/batch", this::handleBatch);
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

    private void handleSearch(HttpExchange exchange) throws IOException {
        handlePost(exchange, "/search", MAX_SEARCH_BODY_BYTES, body -> {
            var result = service.search(body);
            return Json.search(result);
        });
    }

    private void handleContext(HttpExchange exchange) throws IOException {
        handlePost(exchange, "/context", MAX_CONTEXT_BODY_BYTES, body -> {
            var result = service.context(body);
            return Json.context(result);
        });
    }

    private void handleBatch(HttpExchange exchange) throws IOException {
        handlePost(exchange, "/batch", MAX_BATCH_BODY_BYTES, body -> {
            BatchResult result = service.batch(body);
            return Json.batch(result);
        });
    }

    /** Общий путь POST: loopback, method, token, content-type, body limit, JSON. */
    private void handlePost(HttpExchange exchange, String path, int maxBodyBytes, Handler handler)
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
            String provided = exchange.getRequestHeaders().getFirst(TOKEN_HEADER);
            if (!token.equals(provided)) {
                sendError(exchange, 401, "unauthorized", "неверный или отсутствующий " + TOKEN_HEADER);
                return;
            }
            String contentType = exchange.getRequestHeaders().getFirst("Content-Type");
            if (contentType == null
                    || !contentType.toLowerCase(java.util.Locale.ROOT).startsWith("application/json")) {
                sendError(exchange, 415, "unsupported_media_type",
                        "Content-Type должен быть application/json");
                return;
            }
            byte[] body = exchange.getRequestBody().readNBytes(maxBodyBytes + 1);
            if (body.length > maxBodyBytes) {
                sendError(exchange, 413, "body_too_large",
                        "тело запроса больше " + maxBodyBytes + " байт");
                return;
            }
            JsonNode request;
            try {
                request = Json.MAPPER.readTree(body);
            } catch (IOException e) {
                sendError(exchange, 400, "invalid_request", "invalid JSON: " + e.getMessage());
                return;
            }
            ObjectNode payload;
            synchronized (requestLock) {
                payload = handler.handle(request);
            }
            sendJson(exchange, 200, payload);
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

    private static boolean loopback(HttpExchange exchange) {
        return exchange.getRemoteAddress().getAddress().isLoopbackAddress();
    }

    /** Безопасно закрывает exchange, даже если ответ уже отправлен. */
    private static void sendJson(HttpExchange exchange, int status, JsonNode payload) throws IOException {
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
