package com.ilyalivingstone.aiadvent.day18.scheduler;

import com.ilyalivingstone.aiadvent.day18.mcp.McpClientService;
import com.ilyalivingstone.aiadvent.day18.mcp.McpSchemaMapper;
import com.ilyalivingstone.aiadvent.day18.mcp.McpServerProperties;
import com.ilyalivingstone.aiadvent.day18.mcp.McpToolCatalog;
import com.ilyalivingstone.aiadvent.day18.mcp.McpUnavailableException;
import java.util.List;
import java.util.Map;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;

/**
 * Реальный MCP-клиент планировщика.
 *
 * <p>При необходимости переподключается, находит namespace инструмента в
 * каталоге {@code tools/list} и вызывает {@code tools/call}. Только этот путь
 * используется фоновыми запусками и отчётами; прямые вызовы хранилищ из
 * планировщика запрещены архитектурно.</p>
 */
@Component
public class McpSchedulerGateway implements SchedulerMcpGateway {

    private static final Logger log = LoggerFactory.getLogger(McpSchedulerGateway.class);

    private final McpClientService client;
    private final McpToolCatalog catalog;
    private final McpServerProperties properties;

    public McpSchedulerGateway(McpClientService client, McpToolCatalog catalog,
                               McpServerProperties properties) {
        this.client = client;
        this.catalog = catalog;
        this.properties = properties;
    }

    @Override
    public boolean available() {
        return client.state() == McpClientService.State.READY;
    }

    @Override
    public List<String> toolNames() {
        return catalog.bindings().stream().map(binding -> binding.remoteName()).toList();
    }

    @Override
    public Map<String, Object> call(String remoteTool, Map<String, Object> arguments) {
        ensureConnected();
        String namespaced = namespaced(remoteTool);
        try {
            return client.call(namespaced, arguments == null ? Map.of() : arguments);
        } catch (McpUnavailableException error) {
            throw new SchedulerMcpException("MCP-сервер недоступен при вызове " + remoteTool + ": "
                    + error.getMessage(), error);
        } catch (RuntimeException error) {
            throw new SchedulerMcpException("MCP callTool " + namespaced + " завершился ошибкой: "
                    + error.getMessage(), error);
        }
    }

    public void ensureConnected() {
        if (!available()) {
            log.info("MCP-клиент не READY перед запуском задачи, пробую подключиться");
            if (!client.connect(true)) {
                throw new SchedulerMcpException("MCP-клиент недоступен: "
                        + client.status().get("lastError"));
            }
        }
    }

    public String namespaced(String remoteTool) {
        if (remoteTool == null || remoteTool.isBlank()) {
            throw new SchedulerMcpException("Имя MCP-инструмента пустое");
        }
        if (remoteTool.startsWith(McpSchemaMapper.PREFIX + McpSchemaMapper.SEPARATOR)) {
            return remoteTool;
        }
        return catalog.bindings().stream()
                .filter(binding -> remoteTool.equals(binding.remoteName()))
                .map(binding -> binding.namespacedName())
                .findFirst()
                .orElseGet(() -> McpSchemaMapper.namespace(
                        properties.effectiveServerName(), remoteTool));
    }
}
