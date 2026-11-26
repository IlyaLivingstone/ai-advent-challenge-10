package com.ilyalivingstone.aiadvent.day19;

import org.springframework.core.env.Environment;
import org.springframework.stereotype.Component;

/**
 * Фактический адрес этого же приложения во время выполнения.
 *
 * <p>Нужен, когда mock API и собственный MCP-сервер вызываются по HTTP из этого
 * же процесса. {@code server.port} в конфиге может быть {@code 0} (тесты с
 * RANDOM_PORT), поэтому сначала читается {@code local.server.port}, который
 * Spring Boot публикует после старта веб-сервера.</p>
 */
@Component
public class LocalServer {

    public static final int DEFAULT_PORT = 8097;

    private final Environment environment;

    public LocalServer(Environment environment) {
        this.environment = environment;
    }

    public int port() {
        Integer local = environment.getProperty("local.server.port", Integer.class);
        if (local != null && local > 0) {
            return local;
        }
        Integer configured = environment.getProperty("server.port", Integer.class);
        if (configured != null && configured > 0) {
            return configured;
        }
        return DEFAULT_PORT;
    }

    public String baseUrl() {
        return "http://127.0.0.1:" + port();
    }
}
