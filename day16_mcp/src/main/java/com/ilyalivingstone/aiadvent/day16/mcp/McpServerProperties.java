package com.ilyalivingstone.aiadvent.day16.mcp;

import java.time.Duration;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.springframework.boot.context.properties.ConfigurationProperties;

/**
 * Конфигурация MCP-клиента. Один экземпляр приложения подключается к одному
 * MCP-серверу, но транспорт и команда полностью задаются конфигом, поэтому
 * подходит любой stdio- или HTTP-сервер, а не только filesystem из демо.
 */
@ConfigurationProperties(prefix = "app.mcp")
public class McpServerProperties {

    private boolean enabled = true;
    private boolean autoConnect = true;
    private String serverName = "filesystem";
    private String transport = "stdio";
    private String command = "npx";
    private List<String> args = new ArrayList<>();
    private Map<String, String> env = new LinkedHashMap<>();
    private String url = "";
    private Map<String, String> headers = new LinkedHashMap<>();
    private String prepareDirectory = "";
    private boolean seedFiles = true;
    private Duration requestTimeout = Duration.ofSeconds(45);
    private Duration initializationTimeout = Duration.ofSeconds(60);
    private int reconnectAttempts = 2;
    private Duration reconnectDelay = Duration.ofSeconds(3);
    private Duration shutdownTimeout = Duration.ofSeconds(5);
    private int maxTools = 200;
    private boolean failFast;

    public boolean isEnabled() {
        return enabled;
    }

    public void setEnabled(boolean enabled) {
        this.enabled = enabled;
    }

    public boolean isAutoConnect() {
        return autoConnect;
    }

    public void setAutoConnect(boolean autoConnect) {
        this.autoConnect = autoConnect;
    }

    public String getServerName() {
        return serverName;
    }

    public void setServerName(String serverName) {
        this.serverName = serverName;
    }

    public String getTransport() {
        return transport;
    }

    public void setTransport(String transport) {
        this.transport = transport;
    }

    public String getCommand() {
        return command;
    }

    public void setCommand(String command) {
        this.command = command;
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

    public String getUrl() {
        return url;
    }

    public void setUrl(String url) {
        this.url = url;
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
        this.prepareDirectory = prepareDirectory;
    }

    public boolean isSeedFiles() {
        return seedFiles;
    }

    public void setSeedFiles(boolean seedFiles) {
        this.seedFiles = seedFiles;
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

    public boolean isFailFast() {
        return failFast;
    }

    public void setFailFast(boolean failFast) {
        this.failFast = failFast;
    }

    public String normalizedTransport() {
        return transport == null ? "stdio" : transport.strip().toLowerCase();
    }

    public String effectiveServerName() {
        String name = serverName == null ? "" : serverName.strip();
        return name.isEmpty() ? "mcp" : name;
    }
}
