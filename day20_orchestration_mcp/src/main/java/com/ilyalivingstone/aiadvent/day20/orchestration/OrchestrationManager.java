package com.ilyalivingstone.aiadvent.day20.orchestration;

import com.ilyalivingstone.aiadvent.day20.LocalServer;
import com.ilyalivingstone.aiadvent.day20.ToolDefinition;
import com.ilyalivingstone.aiadvent.day20.orchestration.config.McpServerNames;
import com.ilyalivingstone.aiadvent.day20.orchestration.config.OrchestrationProperties;
import com.ilyalivingstone.aiadvent.day20.orchestration.mcp.McpConnection;
import com.ilyalivingstone.aiadvent.day20.orchestration.mcp.McpConnectionState;
import com.ilyalivingstone.aiadvent.day20.orchestration.mcp.McpEndpointResolver;
import com.ilyalivingstone.aiadvent.day20.orchestration.mcp.McpSessionFactory;
import com.ilyalivingstone.aiadvent.day20.orchestration.mcp.McpToolRouter;
import com.ilyalivingstone.aiadvent.day20.orchestration.mcp.OrchestratedToolCatalog;
import com.ilyalivingstone.aiadvent.day20.orchestration.mcp.ToolCallOutcome;
import com.ilyalivingstone.aiadvent.day20.orchestration.mcp.ToolTraceStore;
import jakarta.annotation.PreDestroy;
import java.time.Duration;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.concurrent.atomic.AtomicBoolean;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.context.event.ApplicationReadyEvent;
import org.springframework.context.event.EventListener;
import org.springframework.stereotype.Service;

/**
 * Владелец трёх независимых MCP-соединений Day 20.
 *
 * <p>Этот класс — мост между архитектурой Day 19 и оркестрацией нескольких
 * серверов. Он не подменяет MCP-клиент Day 19 (композиция продолжает работать),
 * а добавляет отдельный каталог projects/crm/filesystem и единый routing для
 * основного агента. Ошибка одного сервера не меняет состояние остальных.</p>
 */
@Service
public class OrchestrationManager {

    private static final Logger log = LoggerFactory.getLogger(OrchestrationManager.class);

    private static final List<String> SERVER_ORDER = List.of(
            McpServerNames.PROJECTS, McpServerNames.CRM, McpServerNames.FILESYSTEM);

    private final OrchestrationProperties properties;
    private final OrchestratedToolCatalog catalog;
    private final ToolTraceStore traceStore;
    private final LocalServer localServer;
    private final Map<String, McpConnection> connections;
    private final McpToolRouter router;
    private final AtomicBoolean closing = new AtomicBoolean();

    public OrchestrationManager(OrchestrationProperties properties,
                                McpSessionFactory sessionFactory,
                                McpEndpointResolver endpointResolver,
                                OrchestratedToolCatalog catalog,
                                ToolTraceStore traceStore,
                                LocalServer localServer) {
        this.properties = properties;
        this.catalog = catalog;
        this.traceStore = traceStore;
        this.localServer = localServer;
        Map<String, McpConnection> built = new LinkedHashMap<>();
        for (String server : SERVER_ORDER) {
            OrchestrationProperties.ServerProperties serverProperties = properties.server(server);
            if (serverProperties == null) {
                serverProperties = defaultProperties(server);
            }
            built.put(server, new McpConnection(server, serverProperties, properties,
                    sessionFactory, endpointResolver, catalog));
        }
        this.connections = java.util.Collections.unmodifiableMap(built);
        this.router = new McpToolRouter(catalog, built);
    }

    @EventListener(ApplicationReadyEvent.class)
    public void onApplicationReady() {
        if (!properties.isAutoConnect()) {
            log.info("Оркестрация MCP auto-connect выключена; соединения по запросу API");
            return;
        }
        startAll();
    }

    public void startAll() {
        connectAll();
        if (properties.isFailFast()) {
            List<String> notReady = new ArrayList<>();
            connections.forEach((name, connection) -> {
                if (connection.enabled() && connection.state() != McpConnectionState.READY) {
                    notReady.add(name + "=" + connection.state());
                }
            });
            if (!notReady.isEmpty()) {
                throw new IllegalStateException("Не все MCP-серверы READY: " + notReady);
            }
        }
    }

    /** Параллельное подключение: один недоступный сервер не задерживает остальные. */
    public void connectAll() {
        List<McpConnection> candidates = new ArrayList<>();
        for (McpConnection connection : connections.values()) {
            if (connection.enabled() && connection.state() != McpConnectionState.READY) {
                candidates.add(connection);
            }
        }
        if (candidates.isEmpty()) {
            return;
        }
        ExecutorService executor = Executors.newVirtualThreadPerTaskExecutor();
        Map<McpConnection, Future<?>> futures = new LinkedHashMap<>();
        try {
            for (McpConnection connection : candidates) {
                futures.put(connection, executor.submit(() -> connection.connect(false)));
            }
            long timeoutMs = connectTimeout().toMillis();
            for (Map.Entry<McpConnection, Future<?>> entry : futures.entrySet()) {
                McpConnection connection = entry.getKey();
                try {
                    entry.getValue().get(timeoutMs, TimeUnit.MILLISECONDS);
                } catch (TimeoutException error) {
                    entry.getValue().cancel(true);
                    connection.forceFail("таймаут подключения " + properties.getInitializationTimeout());
                } catch (ExecutionException error) {
                    connection.forceFail("ошибка подключения: " + message(error.getCause()));
                } catch (InterruptedException error) {
                    Thread.currentThread().interrupt();
                    connection.forceFail("подключение прервано");
                    break;
                }
            }
        } finally {
            executor.shutdownNow();
        }
    }

    public Map<String, Object> reconnect(String server) {
        McpConnection connection = connection(server);
        Map<String, Object> status = connection.reconnect();
        Map<String, Object> view = new LinkedHashMap<>();
        view.put("ok", McpConnectionState.READY.name().equals(status.get("state")));
        view.put("server", server);
        view.put("toolCount", catalog.toolCount(server));
        view.put("catalogToolCount", catalog.toolCount());
        view.put("status", status);
        return view;
    }

    /**
     * Диагностический отказ: каталог инструментов остаётся, но crm-вызовы
     * возвращают unavailable. Используется кнопкой failure в UI, чтобы сценарий
     * начинался с обычного промпта и проходил через routing.
     */
    public Map<String, Object> simulateFailure(String server) {
        McpConnection connection = connection(server);
        Map<String, Object> status = connection.simulateFailure("диагностика отказа из чата");
        Map<String, Object> view = new LinkedHashMap<>();
        view.put("ok", false);
        view.put("server", server);
        view.put("simulated", true);
        view.put("toolCount", catalog.toolCount(server));
        view.put("catalogToolCount", catalog.toolCount());
        view.put("status", status);
        return view;
    }

    public Map<String, Object> shutdown(String server) {
        McpConnection connection = connection(server);
        Map<String, Object> status = connection.shutdown();
        Map<String, Object> view = new LinkedHashMap<>();
        view.put("ok", true);
        view.put("server", server);
        view.put("toolCount", catalog.toolCount(server));
        view.put("catalogToolCount", catalog.toolCount());
        view.put("status", status);
        return view;
    }

    public void closeAll() {
        if (!closing.compareAndSet(false, true)) {
            return;
        }
        ExecutorService executor = Executors.newVirtualThreadPerTaskExecutor();
        try {
            List<Future<?>> futures = new ArrayList<>();
            for (McpConnection connection : connections.values()) {
                futures.add(executor.submit(connection::close));
            }
            long timeoutMs = properties.getShutdownTimeout().plusSeconds(1).toMillis();
            for (Future<?> future : futures) {
                try {
                    future.get(timeoutMs, TimeUnit.MILLISECONDS);
                } catch (TimeoutException error) {
                    future.cancel(true);
                    log.warn("MCP-соединение не закрылось за {}", properties.getShutdownTimeout());
                } catch (ExecutionException error) {
                    log.warn("Ошибка закрытия MCP-соединения: {}", message(error.getCause()));
                } catch (InterruptedException error) {
                    Thread.currentThread().interrupt();
                    break;
                }
            }
        } finally {
            executor.shutdownNow();
        }
        log.info("Все MCP-соединения оркестрации закрыты");
    }

    @PreDestroy
    public void preDestroy() {
        closeAll();
    }

    /** Единственная точка вызова новых MCP-инструментов для сценария. */
    public ToolCallOutcome callTool(String namespacedName, Map<String, Object> arguments) {
        return router.route(namespacedName, arguments);
    }

    /** Результат в форме, которую ToolRegistry отдаёт модели как role=tool. */
    public Map<String, Object> toolResult(String namespacedName, Map<String, Object> arguments) {
        return callTool(namespacedName, arguments).toolMessage();
    }

    public boolean has(String namespacedName) {
        return catalog.contains(namespacedName);
    }

    public List<ToolDefinition> definitions() {
        return catalog.definitions();
    }

    public boolean hasServer(String server) {
        return connections.containsKey(server);
    }

    public List<String> serverNames() {
        return List.copyOf(connections.keySet());
    }

    public McpConnectionState state(String server) {
        return connection(server).state();
    }

    public Map<String, Object> status() {
        Map<String, Object> view = new LinkedHashMap<>();
        view.put("service", "day20-orchestration");
        view.put("port", localServer.port());
        view.put("autoConnect", properties.isAutoConnect());
        view.put("failFast", properties.isFailFast());
        int ready = 0;
        int failed = 0;
        int closed = 0;
        int disabled = 0;
        int connecting = 0;
        List<Map<String, Object>> servers = new ArrayList<>();
        for (McpConnection connection : connections.values()) {
            switch (connection.state()) {
                case READY -> ready++;
                case FAILED -> failed++;
                case CLOSED -> closed++;
                case DISABLED -> disabled++;
                case CONNECTING -> connecting++;
                case IDLE -> {
                    // ещё не подключались
                }
            }
            servers.add(connection.statusView());
        }
        view.put("readyCount", ready);
        view.put("failedCount", failed);
        view.put("closedCount", closed);
        view.put("disabledCount", disabled);
        view.put("connectingCount", connecting);
        view.put("toolCount", catalog.toolCount());
        view.put("collisions", catalog.collisions());
        view.put("servers", servers);
        view.put("trace", traceStore.latest(50));
        return view;
    }

    public Map<String, Object> toolsView() {
        Map<String, Object> view = new LinkedHashMap<>();
        view.put("count", catalog.toolCount());
        view.put("servers", catalog.servers());
        view.put("tools", catalog.views());
        view.put("collisions", catalog.collisions());
        view.put("rejectedTools", catalog.rejectedViews());
        return view;
    }

    public OrchestrationProperties properties() {
        return properties;
    }

    public ToolTraceStore traceStore() {
        return traceStore;
    }

    private McpConnection connection(String server) {
        if (!connections.containsKey(server)) {
            throw new IllegalArgumentException("Неизвестный MCP-сервер: " + server);
        }
        return connections.get(server);
    }

    private Duration connectTimeout() {
        long attempts = Math.max(1, properties.getReconnectAttempts());
        return properties.getInitializationTimeout()
                .plus(properties.getReconnectDelay().multipliedBy(attempts))
                .plusSeconds(5);
    }

    private static OrchestrationProperties.ServerProperties defaultProperties(String server) {
        OrchestrationProperties.ServerProperties serverProperties =
                new OrchestrationProperties.ServerProperties();
        if (McpServerNames.FILESYSTEM.equals(server)) {
            serverProperties.setKind("external");
            serverProperties.setTransport("stdio");
            serverProperties.setCommand("npx");
            serverProperties.setEnabled(false);
        } else {
            serverProperties.setKind("own");
            serverProperties.setTransport("http");
        }
        return serverProperties;
    }

    private static String message(Throwable error) {
        if (error == null) {
            return "неизвестная ошибка";
        }
        String value = error.getMessage();
        return value == null || value.isBlank() ? error.getClass().getSimpleName() : value;
    }
}
