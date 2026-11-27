package com.ilyalivingstone.aiadvent.day20.orchestration.config;

import java.nio.file.Path;
import java.time.Duration;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.springframework.boot.context.properties.ConfigurationProperties;

/**
 * Конфигурация оркестрации: автоподключение, таймауты, лимит инструментов,
 * каталог отчёта и независимые настройки каждого MCP-соединения.
 *
 * <p>Каждый сервер из {@code app.orchestration.servers.<name>} описывается
 * отдельно: включён ли он, собственный он или внешний, транспорт, url/endpoint,
 * команда stdio и дополнительные заголовки.</p>
 */
@ConfigurationProperties(prefix = "app.orchestration")
public class OrchestrationProperties {

    private boolean autoConnect = true;
    private boolean failFast;
    private Duration requestTimeout = Duration.ofSeconds(60);
    private Duration initializationTimeout = Duration.ofSeconds(30);
    private int reconnectAttempts = 2;
    private Duration reconnectDelay = Duration.ofSeconds(1);
    private Duration shutdownTimeout = Duration.ofSeconds(5);
    private int maxTools = 200;
    private Report report = new Report();
    private Map<String, ServerProperties> servers = new LinkedHashMap<>();

    public boolean isAutoConnect() {
        return autoConnect;
    }

    public void setAutoConnect(boolean autoConnect) {
        this.autoConnect = autoConnect;
    }

    public boolean isFailFast() {
        return failFast;
    }

    public void setFailFast(boolean failFast) {
        this.failFast = failFast;
    }

    public Duration getRequestTimeout() {
        return requestTimeout;
    }

    public void setRequestTimeout(Duration requestTimeout) {
        this.requestTimeout = requestTimeout;
    }

    public Duration getInitializationTimeout() {
        return initializationTimeout;
    }

    public void setInitializationTimeout(Duration initializationTimeout) {
        this.initializationTimeout = initializationTimeout;
    }

    public int getReconnectAttempts() {
        return reconnectAttempts;
    }

    public void setReconnectAttempts(int reconnectAttempts) {
        this.reconnectAttempts = reconnectAttempts;
    }

    public Duration getReconnectDelay() {
        return reconnectDelay;
    }

    public void setReconnectDelay(Duration reconnectDelay) {
        this.reconnectDelay = reconnectDelay;
    }

    public Duration getShutdownTimeout() {
        return shutdownTimeout;
    }

    public void setShutdownTimeout(Duration shutdownTimeout) {
        this.shutdownTimeout = shutdownTimeout;
    }

    public int getMaxTools() {
        return maxTools;
    }

    public void setMaxTools(int maxTools) {
        this.maxTools = maxTools;
    }

    public Report getReport() {
        return report;
    }

    public void setReport(Report report) {
        this.report = report == null ? new Report() : report;
    }

    public Map<String, ServerProperties> getServers() {
        return servers;
    }

    public void setServers(Map<String, ServerProperties> servers) {
        this.servers = servers == null ? new LinkedHashMap<>() : servers;
    }

    /** Абсолютный каталог отчёта; одновременно разрешённый корень filesystem-сервера. */
    public Path reportDir() {
        return Path.of(report.getDir()).toAbsolutePath().normalize();
    }

    /** Абсолютный путь файла отчёта. */
    public Path reportPath() {
        return reportDir().resolve(report.getFileName()).normalize();
    }

    public ServerProperties server(String name) {
        return servers == null ? null : servers.get(name);
    }

    /** Параметры файла отчёта. */
    public static class Report {

        private String dir = "";
        private String fileName = "workspace-report.json";

        public String getDir() {
            return dir;
        }

        public void setDir(String dir) {
            this.dir = dir == null ? "" : dir;
        }

        public String getFileName() {
            return fileName;
        }

        public void setFileName(String fileName) {
            this.fileName = fileName == null || fileName.isBlank()
                    ? "workspace-report.json" : fileName;
        }
    }

    /** Настройки одного MCP-соединения. */
    public static class ServerProperties {

        private boolean enabled = true;
        private String kind = "own";
        private String transport = "";
        private String url = "";
        private String endpoint = "";
        private String command = "";
        private List<String> args = new ArrayList<>();
        private Map<String, String> env = new LinkedHashMap<>();
        private Map<String, String> headers = new LinkedHashMap<>();
        private String prepareDirectory = "";

        public boolean isEnabled() {
            return enabled;
        }

        public void setEnabled(boolean enabled) {
            this.enabled = enabled;
        }

        public String getKind() {
            return kind;
        }

        public void setKind(String kind) {
            this.kind = kind;
        }

        public String getTransport() {
            return transport;
        }

        public void setTransport(String transport) {
            this.transport = transport;
        }

        public String getUrl() {
            return url;
        }

        public void setUrl(String url) {
            this.url = url == null ? "" : url;
        }

        public String getEndpoint() {
            return endpoint;
        }

        public void setEndpoint(String endpoint) {
            this.endpoint = endpoint == null ? "" : endpoint;
        }

        public String getCommand() {
            return command;
        }

        public void setCommand(String command) {
            this.command = command == null ? "" : command;
        }

        public List<String> getArgs() {
            return args;
        }

        public void setArgs(List<String> args) {
            this.args = args == null ? new ArrayList<>() : args;
        }

        public Map<String, String> getEnv() {
            return env;
        }

        public void setEnv(Map<String, String> env) {
            this.env = env == null ? new LinkedHashMap<>() : env;
        }

        public Map<String, String> getHeaders() {
            return headers;
        }

        public void setHeaders(Map<String, String> headers) {
            this.headers = headers == null ? new LinkedHashMap<>() : headers;
        }

        public String getPrepareDirectory() {
            return prepareDirectory;
        }

        public void setPrepareDirectory(String prepareDirectory) {
            this.prepareDirectory = prepareDirectory == null ? "" : prepareDirectory;
        }

        public boolean own() {
            return "own".equalsIgnoreCase(kind == null ? "" : kind.strip());
        }

        public String normalizedTransport() {
            String value = transport == null ? "" : transport.strip().toLowerCase();
            if (!value.isEmpty()) {
                return value;
            }
            return own() ? "http" : "stdio";
        }
    }
}
