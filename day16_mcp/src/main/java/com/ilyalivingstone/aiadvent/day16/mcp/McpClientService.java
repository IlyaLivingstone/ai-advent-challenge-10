package com.ilyalivingstone.aiadvent.day16.mcp;

import com.ilyalivingstone.aiadvent.day16.SecretRedactor;
import jakarta.annotation.PreDestroy;
import java.time.Instant;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.atomic.AtomicLong;
import java.util.concurrent.atomic.AtomicReference;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.context.event.ApplicationReadyEvent;
import org.springframework.context.event.EventListener;
import org.springframework.stereotype.Service;
import org.springframework.util.StringUtils;

/**
 * Жизненный цикл MCP-соединения и реальные вызовы callTool.
 *
 * <p>При старте: initialize → tools/list → валидация схем → регистрация в
 * {@link McpToolCatalog}. Ошибка подключения не роняет приложение (если не
 * включён fail-fast): локальные инструменты продолжают работать, а состояние
 * доступно через /api/mcp/status. Повторное подключение — вручную или при
 * транспортной ошибке вызова (reconnect-attempts).</p>
 */
@Service
public class McpClientService implements McpToolInvoker {

    private static final Logger log = LoggerFactory.getLogger(McpClientService.class);

    public enum State {
        DISABLED, IDLE, CONNECTING, READY, FAILED, CLOSED
    }

    private final McpServerProperties properties;
    private final McpSessionFactory sessionFactory;
    private final McpToolCatalog catalog;
    private final Object lock = new Object();
    private final AtomicReference<State> state = new AtomicReference<>(State.IDLE);
    private final AtomicLong calls = new AtomicLong();
    private final AtomicLong toolErrors = new AtomicLong();
    private final AtomicLong failures = new AtomicLong();
    private final AtomicLong connects = new AtomicLong();
    private volatile McpSession session;
    private volatile McpSession.McpServerInfo serverInfo;
    private volatile String lastError;
    private volatile Instant lastErrorAt;
    private volatile Instant connectedAt;
    private volatile int lastConnectAttempts;

    public McpClientService(McpServerProperties properties,
                            McpSessionFactory sessionFactory,
                            McpToolCatalog catalog) {
        this.properties = properties;
        this.sessionFactory = sessionFactory;
        this.catalog = catalog;
        if (!properties.isEnabled()) {
            state.set(State.DISABLED);
        }
    }

    @EventListener(ApplicationReadyEvent.class)
    public void onApplicationReady() {
        if (!properties.isEnabled()) {
            log.info("MCP отключён конфигурацией (app.mcp.enabled=false)");
            return;
        }
        if (!properties.isAutoConnect()) {
            log.info("MCP auto-connect выключен; подключение по запросу /api/mcp/reconnect");
            return;
        }
        prepareDirectory();
        boolean connected = connect(false);
        if (!connected && properties.isFailFast()) {
            throw new IllegalStateException("MCP-сервер недоступен: " + lastError);
        }
    }

    /**
     * Подключение с повторами. Возвращает true, если состояние READY.
     *
     * @param throwOnFailure пробросить исключение после исчерпания попыток
     */
    public boolean connect(boolean throwOnFailure) {
        if (!properties.isEnabled()) {
            state.set(State.DISABLED);
            catalog.clear();
            return false;
        }
        synchronized (lock) {
            state.set(State.CONNECTING);
            closeSessionQuietly();
            catalog.clear();
            int attempts = Math.max(1, properties.getReconnectAttempts());
            lastConnectAttempts = 0;
            RuntimeException lastFailure = null;
            for (int attempt = 1; attempt <= attempts; attempt++) {
                lastConnectAttempts = attempt;
                try {
                    openSession();
                    state.set(State.READY);
                    connectedAt = Instant.now();
                    lastError = null;
                    connects.incrementAndGet();
                    log.info("MCP подключён: server={} transport={} tools={}",
                            properties.effectiveServerName(), properties.normalizedTransport(),
                            catalog.bindings().size());
                    return true;
                } catch (Exception error) {
                    lastFailure = error instanceof RuntimeException runtime
                            ? runtime
                            : new IllegalStateException(String.valueOf(error.getMessage()), error);
                    recordError("Подключение MCP (попытка " + attempt + "/" + attempts + "): "
                            + message(error));
                    log.warn("MCP подключение не удалось (попытка {}/{}): {}",
                            attempt, attempts, message(error));
                    closeSessionQuietly();
                    catalog.clear();
                    if (attempt < attempts && sleep(properties.getReconnectDelay())) {
                        continue;
                    }
                    break;
                }
            }
            state.set(State.FAILED);
            if (throwOnFailure) {
                throw lastFailure == null
                        ? new McpUnavailableException("MCP-сервер недоступен")
                        : new McpUnavailableException("MCP-сервер недоступен: " + lastError, lastFailure);
            }
            return false;
        }
    }

    /** Подключение или переподключение по запросу API/UI. */
    public Map<String, Object> reconnect() {
        prepareDirectory();
        connect(false);
        return status();
    }

    /** Режим shutdown: закрыть stdio-процесс/HTTP-сессию и убрать MCP-инструменты из модели. */
    public Map<String, Object> shutdown() {
        synchronized (lock) {
            closeSessionQuietly();
            catalog.clear();
            serverInfo = null;
            state.set(State.CLOSED);
            connectedAt = null;
            log.info("MCP-соединение закрыто (shutdown)");
        }
        return status();
    }

    @Override
    public Map<String, Object> call(String namespacedName, Map<String, Object> arguments) {
        McpSession active = session;
        if (state.get() != State.READY || active == null) {
            throw new McpUnavailableException("MCP-сервер недоступен (state=" + state.get()
                    + (lastError == null ? "" : ", error=" + lastError) + ")");
        }
        McpToolBinding binding = catalog.find(namespacedName).orElseThrow(() ->
                new McpToolCallException("MCP-инструмент не зарегистрирован: " + namespacedName));
        calls.incrementAndGet();
        McpSession.McpCallResult result;
        try {
            result = active.callTool(binding.remoteName(),
                    arguments == null ? Map.of() : arguments);
        } catch (RuntimeException first) {
            failures.incrementAndGet();
            recordError("Вызов MCP " + namespacedName + ": " + message(first));
            log.warn("MCP callTool {} завершился ошибкой транспорта: {}", namespacedName, message(first));
            if (!connect(false)) {
                throw new McpToolCallException("MCP callTool " + namespacedName
                        + " не выполнен, переподключение не удалось: " + message(first), first);
            }
            McpToolBinding refreshed = catalog.find(namespacedName).orElseThrow(() ->
                    new McpToolCallException("После переподключения MCP-инструмент недоступен: "
                            + namespacedName));
            try {
                result = session.callTool(refreshed.remoteName(),
                        arguments == null ? Map.of() : arguments);
            } catch (RuntimeException second) {
                failures.incrementAndGet();
                recordError("Повторный вызов MCP " + namespacedName + ": " + message(second));
                throw new McpToolCallException("MCP callTool " + namespacedName
                        + " завершился ошибкой: " + message(second), second);
            }
        }
        if (result.error()) {
            toolErrors.incrementAndGet();
        }
        return resultView(binding, result);
    }

    public Map<String, Object> status() {
        Map<String, Object> view = new LinkedHashMap<>();
        State current = state.get();
        view.put("state", current.name());
        view.put("enabled", properties.isEnabled());
        view.put("autoConnect", properties.isAutoConnect());
        view.put("connected", current == State.READY);
        view.put("serverName", properties.effectiveServerName());
        view.put("transport", properties.normalizedTransport());
        view.put("command", safeCommand());
        view.put("url", SecretRedactor.redactUrl(properties.getUrl()));
        view.put("connectedAt", connectedAt == null ? null : connectedAt.toString());
        view.put("lastError", lastError);
        view.put("lastErrorAt", lastErrorAt == null ? null : lastErrorAt.toString());
        view.put("lastConnectAttempts", lastConnectAttempts);
        view.put("calls", calls.get());
        view.put("toolErrors", toolErrors.get());
        view.put("transportFailures", failures.get());
        view.put("connects", connects.get());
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
        view.put("toolCount", catalog.bindings().size());
        view.put("tools", catalog.views());
        view.put("rejectedTools", catalog.rejectedViews());
        Map<String, Object> config = new LinkedHashMap<>();
        config.put("requestTimeout", String.valueOf(properties.getRequestTimeout()));
        config.put("initializationTimeout", String.valueOf(properties.getInitializationTimeout()));
        config.put("reconnectAttempts", properties.getReconnectAttempts());
        config.put("reconnectDelay", String.valueOf(properties.getReconnectDelay()));
        config.put("shutdownTimeout", String.valueOf(properties.getShutdownTimeout()));
        config.put("maxTools", properties.getMaxTools());
        config.put("failFast", properties.isFailFast());
        config.put("httpHeaderNames", properties.getHeaders().keySet().stream().sorted().toList());
        view.put("config", config);
        return view;
    }

    public State state() {
        return state.get();
    }

    public List<Map<String, Object>> toolsView() {
        return catalog.views();
    }

    @PreDestroy
    public void close() {
        synchronized (lock) {
            boolean wasOpen = session != null || state.get() == State.READY;
            closeSessionQuietly();
            catalog.clear();
            if (wasOpen) {
                state.set(State.CLOSED);
            }
        }
    }

    /** Отдельный демо-каталог для filesystem-сервера; на другие серверы не влияет. */
    private void prepareDirectory() {
        String directory = properties.getPrepareDirectory();
        if (directory == null || directory.isBlank()) {
            return;
        }
        try {
            java.nio.file.Path path = java.nio.file.Path.of(directory);
            java.nio.file.Files.createDirectories(path);
            if (properties.isSeedFiles()) {
                seedDemoFiles(path);
            }
        } catch (java.io.IOException | RuntimeException error) {
            log.warn("Не удалось создать MCP-каталог {}: {}", directory, error.getMessage());
        }
    }

    /** Кладёт в демо-каталог файлы для смешанного сценария; существующие не трогает. */
    private static void seedDemoFiles(java.nio.file.Path directory) throws java.io.IOException {
        java.nio.file.Path readme = directory.resolve("readme.txt");
        if (java.nio.file.Files.notExists(readme)) {
            java.nio.file.Files.writeString(readme,
                    "Привет из MCP-каталога Day 16!\n"
                            + "Этот файл создан при старте сервиса для проверки реального MCP callTool.\n",
                    java.nio.charset.StandardCharsets.UTF_8);
        }
        java.nio.file.Path notes = directory.resolve("notes.txt");
        if (java.nio.file.Files.notExists(notes)) {
            java.nio.file.Files.writeString(notes,
                    "Второй файл демо-каталога MCP.\n",
                    java.nio.charset.StandardCharsets.UTF_8);
        }
    }

    private void openSession() {
        McpSession candidate = sessionFactory.open(properties);
        boolean initialized = false;
        try {
            McpSession.McpServerInfo info = candidate.initialize();
            List<McpSession.McpToolDescriptor> descriptors = candidate.listTools();
            McpToolMapping mapping = McpSchemaMapper.map(
                    properties.effectiveServerName(), descriptors, properties.getMaxTools());
            catalog.update(properties.effectiveServerName(), mapping);
            serverInfo = info;
            session = candidate;
            initialized = true;
            if (!mapping.rejected().isEmpty()) {
                log.warn("MCP tools/list: {} инструментов отклонено при проверке схемы: {}",
                        mapping.rejected().size(), mapping.rejected());
            }
            log.info("MCP tools/list: получено {}, зарегистрировано {}",
                    descriptors == null ? 0 : descriptors.size(), mapping.tools().size());
        } finally {
            if (!initialized) {
                try {
                    candidate.close();
                } catch (RuntimeException ignored) {
                    // закрываем несостоявшуюся сессию
                }
            }
        }
    }

    private Map<String, Object> resultView(McpToolBinding binding, McpSession.McpCallResult result) {
        List<Map<String, Object>> parts = new ArrayList<>();
        List<String> texts = new ArrayList<>();
        for (McpSession.McpContentPart part : result.content()) {
            Map<String, Object> partView = new LinkedHashMap<>();
            partView.put("type", part.type());
            if (part.text() != null) {
                partView.put("text", part.text());
                texts.add(part.text());
            }
            if (part.data() != null && !part.data().isEmpty()) {
                partView.put("data", part.data());
            }
            parts.add(partView);
        }
        String text = String.join("\n", texts);
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("ok", !result.error());
        out.put("isError", result.error());
        if (result.error()) {
            out.put("error", text.isBlank() ? "MCP tool вернул isError=true" : text);
        } else {
            out.put("result", text);
        }
        if (!parts.isEmpty()) {
            out.put("content", parts);
        }
        if (result.structuredContent() != null) {
            out.put("structuredContent", result.structuredContent());
        }
        Map<String, Object> mcp = new LinkedHashMap<>();
        mcp.put("server", binding.serverName());
        mcp.put("tool", binding.remoteName());
        mcp.put("namespacedName", binding.namespacedName());
        out.put("mcp", mcp);
        return out;
    }

    private void closeSessionQuietly() {
        McpSession current = session;
        session = null;
        if (current == null) {
            return;
        }
        java.time.Duration timeout = properties.getShutdownTimeout();
        java.util.concurrent.ExecutorService closer = java.util.concurrent.Executors.newVirtualThreadPerTaskExecutor();
        try {
            java.util.concurrent.Future<?> future = closer.submit(current::close);
            if (timeout != null && !timeout.isZero() && !timeout.isNegative()) {
                future.get(timeout.toMillis(), java.util.concurrent.TimeUnit.MILLISECONDS);
            } else {
                future.get();
            }
        } catch (java.util.concurrent.TimeoutException error) {
            log.warn("MCP-сессия не закрылась за {}; продолжаем shutdown", timeout);
        } catch (InterruptedException error) {
            Thread.currentThread().interrupt();
        } catch (java.util.concurrent.ExecutionException | RuntimeException error) {
            log.warn("Ошибка закрытия MCP-сессии: {}", message(error));
        } finally {
            closer.shutdownNow();
        }
    }

    private void recordError(String error) {
        lastError = error;
        lastErrorAt = Instant.now();
    }

    private String safeCommand() {
        StringBuilder command = new StringBuilder(String.valueOf(properties.getCommand()));
        for (String argument : properties.getArgs()) {
            command.append(' ').append(argument);
        }
        return SecretRedactor.redactText(command.toString());
    }

    private static String message(Throwable error) {
        String message = error.getMessage();
        if (!StringUtils.hasText(message)) {
            return error.getClass().getSimpleName();
        }
        return SecretRedactor.redactText(message);
    }

    private static boolean sleep(java.time.Duration delay) {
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
