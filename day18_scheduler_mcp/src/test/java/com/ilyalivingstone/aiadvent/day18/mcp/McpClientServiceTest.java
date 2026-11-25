package com.ilyalivingstone.aiadvent.day18.mcp;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.time.Duration;
import java.util.ArrayList;
import java.util.ArrayDeque;
import java.util.Deque;
import java.util.List;
import java.util.Map;
import com.ilyalivingstone.aiadvent.day18.LocalServer;
import com.ilyalivingstone.aiadvent.day18.mcp.server.McpServerEndpointProperties;
import org.junit.jupiter.api.Test;
import org.springframework.mock.env.MockEnvironment;

class McpClientServiceTest {

    private static final String TOOL = "mcp__crm__get_customer";

    @Test
    void connectsListsToolsAndCallsMcpToolForReal() {
        FakeSession session = new FakeSession();
        session.result = new McpSession.McpCallResult(false,
                List.of(new McpSession.McpContentPart("text", "фактический клиент ООО «Ромашка»", Map.of())),
                null);
        FakeFactory factory = new FakeFactory(session);
        McpClientService service = service(factory);

        assertThat(service.connect(false)).isTrue();
        assertThat(service.state()).isEqualTo(McpClientService.State.READY);
        assertThat(service.status()).containsEntry("connected", true)
                .containsEntry("toolCount", 1);
        assertThat(service.toolsView()).singleElement()
                .satisfies(tool -> assertThat(tool.get("name")).isEqualTo(TOOL));

        Map<String, Object> result = service.call(TOOL, Map.of("customerId", "C-1001"));

        assertThat(result).containsEntry("ok", true)
                .containsEntry("isError", false)
                .containsEntry("result", "фактический клиент ООО «Ромашка»");
        assertThat(session.calls).singleElement()
                .satisfies(call -> assertThat(call).containsEntry("remote", "get_customer")
                        .containsEntry("customerId", "C-1001"));
        assertThat(service.status()).containsEntry("calls", 1L);
    }

    @Test
    void mcpIsErrorBecomesToolErrorNotSuccess() {
        FakeSession session = new FakeSession();
        session.result = new McpSession.McpCallResult(true,
                List.of(new McpSession.McpContentPart("text", "Access denied: outside allowed directories", Map.of())),
                null);
        McpClientService service = service(new FakeFactory(session));
        service.connect(false);

        Map<String, Object> result = service.call(TOOL, Map.of("path", "/etc/passwd"));

        assertThat(result).containsEntry("ok", false)
                .containsEntry("isError", true)
                .containsEntry("error", "Access denied: outside allowed directories");
        assertThat(service.status()).containsEntry("toolErrors", 1L);
        assertThat(service.state()).isEqualTo(McpClientService.State.READY);
    }

    @Test
    void unavailableServerDoesNotBreakAppAndKeepsLocalTools() {
        McpServerProperties properties = properties();
        FakeFactory failing = new FakeFactory();
        failing.failOpen = true;
        McpToolCatalog catalog = new McpToolCatalog();
        McpClientService service = new McpClientService(properties, failing, catalog, resolver());

        assertThat(service.connect(false)).isFalse();
        assertThat(service.state()).isEqualTo(McpClientService.State.FAILED);
        assertThat(service.status().get("lastError")).asString().containsIgnoringCase("недоступен");
        assertThat(catalog.definitions()).isEmpty();
        assertThatThrownBy(() -> service.call(TOOL, Map.of()))
                .isInstanceOf(McpUnavailableException.class)
                .hasMessageContaining("недоступен");
    }

    @Test
    void reconnectAfterTransportErrorRecoversSession() {
        FakeSession broken = new FakeSession();
        broken.failCalls = true;
        FakeSession healthy = new FakeSession();
        healthy.result = new McpSession.McpCallResult(false,
                List.of(new McpSession.McpContentPart("text", "восстановлено", Map.of())), null);
        FakeFactory factory = new FakeFactory(broken, healthy);
        McpClientService service = service(factory);
        service.connect(false);

        Map<String, Object> result = service.call(TOOL, Map.of("customerId", "C-1001"));

        assertThat(result).containsEntry("ok", true).containsEntry("result", "восстановлено");
        assertThat(factory.openCount).isEqualTo(2);
        assertThat(broken.closed).isTrue();
        assertThat(service.state()).isEqualTo(McpClientService.State.READY);
    }

    @Test
    void shutdownRemovesMcpToolsAndClosesSession() {
        FakeSession session = new FakeSession();
        McpClientService service = service(new FakeFactory(session));
        service.connect(false);

        Map<String, Object> status = service.shutdown();

        assertThat(status).containsEntry("state", "CLOSED").containsEntry("toolCount", 0);
        assertThat(session.closed).isTrue();
        assertThatThrownBy(() -> service.call(TOOL, Map.of()))
                .isInstanceOf(McpUnavailableException.class)
                .hasMessageContaining("state=CLOSED");
    }

    @Test
    void disabledMcpStaysDisabled() {
        McpServerProperties properties = properties();
        properties.setEnabled(false);
        FakeFactory factory = new FakeFactory();
        McpClientService service = new McpClientService(properties, factory, new McpToolCatalog(), resolver());

        assertThat(service.connect(false)).isFalse();
        assertThat(service.state()).isEqualTo(McpClientService.State.DISABLED);
        assertThat(factory.openCount).isZero();
    }

    private McpClientService service(FakeFactory factory) {
        return new McpClientService(properties(), factory, new McpToolCatalog(), resolver());
    }

    private McpEndpointResolver resolver() {
        McpServerEndpointProperties serverProperties = new McpServerEndpointProperties();
        serverProperties.setEndpoint("/mcp");
        LocalServer localServer = new LocalServer(new MockEnvironment()
                .withProperty("server.port", "8096"));
        return new McpEndpointResolver(localServer, serverProperties);
    }

    private McpServerProperties properties() {
        McpServerProperties properties = new McpServerProperties();
        properties.setServerName("crm");
        properties.setTransport("http");
        properties.setReconnectAttempts(1);
        properties.setReconnectDelay(Duration.ZERO);
        properties.setRequestTimeout(Duration.ofSeconds(2));
        properties.setInitializationTimeout(Duration.ofSeconds(2));
        return properties;
    }

    private static final class FakeFactory implements McpSessionFactory {
        private final Deque<FakeSession> sessions = new ArrayDeque<>();
        private boolean failOpen;
        private int openCount;

        private FakeFactory(FakeSession... sessions) {
            this.sessions.addAll(List.of(sessions));
        }

        @Override
        public McpSession open(McpServerProperties properties) {
            openCount++;
            if (failOpen) {
                throw new IllegalStateException("Недоступен: no such command");
            }
            FakeSession session = sessions.poll();
            if (session == null) {
                throw new IllegalStateException("Нет подготовленной MCP-сессии");
            }
            return session;
        }
    }

    private static final class FakeSession implements McpSession {
        private final List<Map<String, Object>> calls = new ArrayList<>();
        private McpCallResult result = new McpCallResult(false, List.of(), null);
        private boolean failCalls;
        private boolean closed;

        @Override
        public McpServerInfo initialize() {
            return new McpServerInfo("fake-crm-server", "1.0.0", "2025-06-18", "instructions",
                    Map.of("tools", Map.of("listChanged", false)));
        }

        @Override
        public List<McpToolDescriptor> listTools() {
            return List.of(new McpToolDescriptor("get_customer", "Возвращает клиента CRM",
                    Map.of("type", "object",
                            "properties", Map.of("customerId", Map.of("type", "string")),
                            "required", List.of("customerId"))));
        }

        @Override
        public McpCallResult callTool(String remoteName, Map<String, Object> arguments) {
            if (failCalls) {
                throw new IllegalStateException("transport connection reset");
            }
            Map<String, Object> call = new java.util.LinkedHashMap<>();
            call.put("remote", remoteName);
            call.putAll(arguments);
            calls.add(call);
            return result;
        }

        @Override
        public void close() {
            closed = true;
        }
    }
}
