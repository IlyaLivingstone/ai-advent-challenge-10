package com.ilyalivingstone.aiadvent.day20.orchestration.mcp;

import com.ilyalivingstone.aiadvent.day20.SecretRedactor;
import com.ilyalivingstone.aiadvent.day20.orchestration.config.OrchestrationProperties;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.concurrent.atomic.AtomicLong;
import java.util.concurrent.atomic.AtomicReference;
import java.util.concurrent.locks.ReentrantLock;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.util.StringUtils;

/**
 * Одно независимое MCP-соединение: собственные состояние, lock, счётчики,
 * сессия и таймауты.
 *
 * <p>Ошибка этого соединения не меняет состояние и каталог остальных. Во время
 * {@code callTool} транспортная ошибка переводит соединение в {@code FAILED},
 * снимает его инструменты и возвращает unavailable-результат; неявного
 * reconnect нет — восстановление только явным
 * {@code POST /api/orchestration/connections/{server}/reconnect}.</p>
 */
public class McpConnection {

    private static final Logger log = LoggerFactory.getLogger(McpConnection.class);

    private final String serverName;
    private final OrchestrationProperties.ServerProperties serverProperties;
    private final OrchestrationProperties properties;
    private final McpSessionFactory sessionFactory;
    private final McpEndpointResolver endpointResolver;
    private final OrchestratedToolCatalog catalog;
    private final ReentrantLock lock = new ReentrantLock();
    private final AtomicReference<McpConnectionState> state = new AtomicReference<>();
    private final AtomicLong calls = new AtomicLong();
    private final AtomicLong toolErrors = new AtomicLong();
    private final AtomicLong transportFailures = new AtomicLong();
    private final AtomicLong connects = new AtomicLong();
    private volatile McpSession session;
    private volatile McpSession.McpServerInfo serverInfo;
    private volatile String lastError;
    private volatile Instant lastErrorAt;
    private volatile Instant connectedAt;
    private volatile int lastConnectAttempts;

    public McpConnection(String serverName,
                         OrchestrationProperties.ServerProperties serverProperties,
                         OrchestrationProperties properties,
                         McpSessionFactory sessionFactory,
                         McpEndpointResolver endpointResolver,
                         OrchestratedToolCatalog catalog) {
        this.serverName = serverName;
        this.serverProperties = serverProperties;
        this.properties = properties;
        this.sessionFactory = sessionFactory;
        this.endpointResolver = endpointResolver;
        this.catalog = catalog;
        this.state.set(serverProperties.isEnabled()
                ? McpConnectionState.IDLE : McpConnectionState.DISABLED);
    }

    public String serverName() {
        return serverName;
    }

    public boolean enabled() {
        return serverProperties.isEnabled();
    }

    public McpConnectionState state() {
        return state.get();
    }

    public String lastError() {
        return lastError;
    }

    /**
     * Подключение с повторами {@code reconnect-attempts}.
     *
     * @param throwOnFailure пробросить {@link McpUnavailableException} после исчерпания попыток
     * @return true, если состояние READY
     */
    public boolean connect(boolean throwOnFailure) {
        if (!serverProperties.isEnabled()) {
            lock.lock();
            try {
                closeSessionQuietly();
                catalog.remove(serverName);
                serverInfo = null;
                connectedAt = null;
                state.set(McpConnectionState.DISABLED);
                log.info("MCP-соединение '{}' отключено конфигурацией", serverName);
            } finally {
                lock.unlock();
            }
            return false;
        }
        lock.lock();
        try {
            state.set(McpConnectionState.CONNECTING);
            closeSessionQuietly();
            catalog.remove(serverName);
            serverInfo = null;
            connectedAt = null;
            int attempts = Math.max(1, properties.getReconnectAttempts());
            lastConnectAttempts = 0;
            RuntimeException lastFailure = null;
            for (int attempt = 1; attempt <= attempts; attempt++) {
                lastConnectAttempts = attempt;
                try {
                    if (openSession()) {
                        return true;
                    }
                    // соединение было отменено извне (таймаут старта/остановка)
                    return false;
                } catch (Exception error) {
                    lastFailure = error instanceof RuntimeException runtime
                            ? runtime
                            : new IllegalStateException(message(error), error);
                    recordError("Подключение MCP '" + serverName + "' (попытка "
                            + attempt + "/" + attempts + "): " + message(error));
                    log.warn("MCP[{}] подключение не удалось (попытка {}/{}): {}",
                            serverName, attempt, attempts, message(error));
                    closeSessionQuietly();
                    catalog.remove(serverName);
                    serverInfo = null;
                    if (attempt < attempts && sleep(properties.getReconnectDelay())) {
                        continue;
                    }
                    break;
                }
            }
            state.set(McpConnectionState.FAILED);
            if (throwOnFailure) {
                throw lastFailure == null
                        ? new McpUnavailableException("MCP-сервер '" + serverName + "' недоступен")
                        : new McpUnavailableException("MCP-сервер '" + serverName
                                + "' недоступен: " + lastError, lastFailure);
            }
            return false;
        } finally {
            lock.unlock();
        }
    }

    /** Переподключение по запросу API/UI; затрагивает только это соединение. */
    public Map<String, Object> reconnect() {
        connect(false);
        return statusView();
    }

    /** Явный shutdown: закрыть сессию/stdio-процесс и снять инструменты сервера. */
    public Map<String, Object> shutdown() {
        lock.lock();
        try {
            closeSessionQuietly();
            catalog.remove(serverName);
            serverInfo = null;
            connectedAt = null;
            lastError = null;
            lastErrorAt = null;
            state.set(McpConnectionState.CLOSED);
            log.info("MCP-соединение '{}' закрыто через shutdown", serverName);
        } finally {
            lock.unlock();
        }
        return statusView();
    }

    /** Идемпотентное закрытие при остановке приложения. */
    public void close() {
        lock.lock();
        try {
            closeSessionQuietly();
            catalog.remove(serverName);
            serverInfo = null;
            connectedAt = null;
            state.set(McpConnectionState.CLOSED);
        } finally {
            lock.unlock();
        }
    }

    /** Вызов инструмента на этом соединении; транспортная ошибка переводит в FAILED. */
    public McpSession.McpCallResult invoke(McpToolBinding binding, Map<String, Object> arguments) {
        McpConnectionState current = state.get();
        McpSession active = session;
        if (current != McpConnectionState.READY || active == null) {
            throw new McpUnavailableException("MCP-сервер '" + serverName
                    + "' недоступен (state=" + current + ")");
        }
        calls.incrementAndGet();
        try {
            McpSession.McpCallResult result = active.callTool(binding.remoteName(),
                    arguments == null ? Map.of() : arguments);
            if (result.error()) {
                toolErrors.incrementAndGet();
            }
            return result;
        } catch (RuntimeException error) {
            transportFailures.incrementAndGet();
            String message = message(error);
            failAfterTransportError(binding.namespacedName(), message);
            throw new McpToolCallException("MCP callTool '" + binding.namespacedName()
                    + "' завершился ошибкой транспорта: " + message, error);
        }
    }

    /**
     * Диагностическая симуляция недоступности: MCP-сессия закрывается, состояние
     * становится FAILED, но каталог инструментов сохраняется. Модель продолжает
     * видеть tools сервера и получает фактический unavailable при вызове — это
     * позволяет проверить деградацию из обычного chat tool-loop.
     */
    public Map<String, Object> simulateFailure(String reason) {
        lock.lock();
        try {
            closeSessionQuietly();
            serverInfo = null;
            connectedAt = null;
            state.set(McpConnectionState.FAILED);
            recordError("Симуляция недоступности MCP-сервера '" + serverName + "': "
                    + (reason == null || reason.isBlank() ? "сервер не отвечает" : reason));
            log.warn("MCP[{}] переведён в FAILED диагностической симуляцией", serverName);
        } finally {
            lock.unlock();
        }
        return statusView();
    }

    /** Помечает соединение FAILED по внешнему таймауту старта, не дожидаясь connect. */
    public void forceFail(String reason) {
        if (state.compareAndSet(McpConnectionState.CONNECTING, McpConnectionState.FAILED)) {
            recordError(reason);
            closeSessionQuietly();
            catalog.remove(serverName);
            serverInfo = null;
            log.warn("MCP[{}] принудительно помечен FAILED: {}", serverName, reason);
        }
    }

    public Map<String, Object> statusView() {
        Map<String, Object> view = new LinkedHashMap<>();
        McpConnectionState current = state.get();
        view.put("name", serverName);
        view.put("kind", serverProperties.own() ? "own" : "external");
        view.put("transport", serverProperties.normalizedTransport());
        view.put("enabled", serverProperties.isEnabled());
        view.put("state", current.name());
        view.put("connected", current == McpConnectionState.READY);
        view.put("endpoint", endpointPath());
        view.put("url", urlView());
        view.put("command", commandView());
        view.put("connectedAt", connectedAt == null ? null : connectedAt.toString());
        view.put("lastError", lastError);
        view.put("lastErrorAt", lastErrorAt == null ? null : lastErrorAt.toString());
        view.put("lastConnectAttempts", lastConnectAttempts);
        view.put("connects", connects.get());
        view.put("calls", calls.get());
        view.put("toolErrors", toolErrors.get());
        view.put("transportFailures", transportFailures.get());
        view.put("toolCount", catalog.toolCount(serverName));
        McpSession.McpServerInfo info = serverInfo;
        if (info == null) {
            view.put("serverInfo", null);
        } else {
            Map<String, Object> server = new LinkedHashMap<>();
            server.put("name", info.name());
            server.put("version", info.version());
            server.put("protocolVersion", info.protocolVersion());
            server.put("instructions", info.instructions());
            server.put("capabilities", info.capabilities());
            view.put("serverInfo", server);
        }
        List<Map<String, Object>> tools = catalog.bindings(serverName).stream().map(binding -> {
            Map<String, Object> tool = new LinkedHashMap<>();
            tool.put("name", binding.namespacedName());
            tool.put("remoteName", binding.remoteName());
            tool.put("description", binding.definition().description());
            tool.put("inputSchema", binding.inputSchema());
            return tool;
        }).toList();
        view.put("tools", tools);
        return view;
    }

    private boolean openSession() {
        McpSession candidate = null;
        boolean adopted = false;
        try {
            prepareDirectory();
            candidate = sessionFactory.open(serverName, serverProperties);
            McpSession.McpServerInfo info = candidate.initialize();
            List<McpSession.McpToolDescriptor> descriptors = candidate.listTools();
            McpToolMapping mapping = McpSchemaMapper.map(
                    serverName, descriptors, properties.getMaxTools());
            session = candidate;
            serverInfo = info;
            catalog.put(serverName, mapping);
            adopted = true;
            if (!state.compareAndSet(McpConnectionState.CONNECTING, McpConnectionState.READY)) {
                // соединение отменено извне во время initialize
                closeSessionQuietly();
                catalog.remove(serverName);
                serverInfo = null;
                return false;
            }
            connectedAt = Instant.now();
            lastError = null;
            lastErrorAt = null;
            connects.incrementAndGet();
            if (!mapping.rejected().isEmpty()) {
                log.warn("MCP[{}] tools/list: отклонено {} инструментов: {}",
                        serverName, mapping.rejected().size(), mapping.rejected());
            }
            log.info("MCP[{}] подключён: transport={} tools={}",
                    serverName, serverProperties.normalizedTransport(), mapping.tools().size());
            return true;
        } finally {
            if (!adopted && candidate != null) {
                closeQuietly(candidate);
            }
        }
    }

    private void prepareDirectory() {
        String directory = serverProperties.getPrepareDirectory();
        if (directory == null || directory.isBlank()) {
            return;
        }
        try {
            Files.createDirectories(Path.of(directory).toAbsolutePath().normalize());
        } catch (java.io.IOException error) {
            throw new IllegalStateException("Не удалось создать каталог " + directory
                    + ": " + message(error), error);
        }
    }

    private void failAfterTransportError(String namespacedName, String message) {
        lock.lock();
        try {
            if (state.get() == McpConnectionState.READY) {
                closeSessionQuietly();
                catalog.remove(serverName);
                serverInfo = null;
                connectedAt = null;
                state.set(McpConnectionState.FAILED);
                recordError("Транспортная ошибка вызова '" + namespacedName + "': " + message);
                log.warn("MCP[{}] переведён в FAILED после транспортной ошибки: {}",
                        serverName, message);
            }
        } finally {
            lock.unlock();
        }
    }

    private void closeSessionQuietly() {
        McpSession current = session;
        session = null;
        if (current == null) {
            return;
        }
        Duration timeout = properties.getShutdownTimeout();
        ExecutorService closer = Executors.newVirtualThreadPerTaskExecutor();
        try {
            Future<?> future = closer.submit(current::close);
            if (timeout != null && !timeout.isZero() && !timeout.isNegative()) {
                future.get(timeout.toMillis(), TimeUnit.MILLISECONDS);
            } else {
                future.get();
            }
        } catch (TimeoutException error) {
            log.warn("MCP[{}] сессия не закрылась за {}; продолжаем shutdown", serverName, timeout);
        } catch (InterruptedException error) {
            Thread.currentThread().interrupt();
        } catch (ExecutionException | RuntimeException error) {
            log.warn("MCP[{}] ошибка закрытия сессии: {}", serverName, message(error));
        } finally {
            closer.shutdownNow();
        }
    }

    private static void closeQuietly(McpSession session) {
        try {
            session.close();
        } catch (RuntimeException ignored) {
            // сессия уже закрыта
        }
    }

    private void recordError(String error) {
        lastError = SecretRedactor.redactText(error);
        lastErrorAt = Instant.now();
    }

    private String endpointPath() {
        try {
            return endpointResolver.endpointPath(serverName, serverProperties);
        } catch (RuntimeException error) {
            return null;
        }
    }

    private String urlView() {
        if ("stdio".equals(serverProperties.normalizedTransport())) {
            return null;
        }
        try {
            return SecretRedactor.redactUrl(endpointResolver.resolve(serverName, serverProperties));
        } catch (RuntimeException error) {
            return null;
        }
    }

    private String commandView() {
        if (!"stdio".equals(serverProperties.normalizedTransport())) {
            return null;
        }
        StringBuilder command = new StringBuilder(String.valueOf(serverProperties.getCommand()));
        for (String argument : serverProperties.getArgs()) {
            command.append(' ').append(argument);
        }
        return SecretRedactor.redactText(command.toString());
    }

    private static String message(Throwable error) {
        if (error == null) {
            return "неизвестная ошибка";
        }
        String message = error.getMessage();
        if (!StringUtils.hasText(message)) {
            message = error.getClass().getSimpleName();
        }
        Throwable root = error;
        while (root.getCause() != null && root.getCause() != root) {
            root = root.getCause();
        }
        String rootMessage = root.getMessage();
        if (root != error && StringUtils.hasText(rootMessage) && !message.contains(rootMessage)) {
            message = message + ": " + rootMessage;
        }
        return SecretRedactor.redactText(message);
    }

    private static boolean sleep(Duration delay) {
        if (delay == null || delay.isZero() || delay.isNegative()) {
            return true;
        }
        try {
            Thread.sleep(delay.toMillis());
            return true;
        } catch (InterruptedException error) {
            Thread.currentThread().interrupt();
            return false;
        }
    }
}
