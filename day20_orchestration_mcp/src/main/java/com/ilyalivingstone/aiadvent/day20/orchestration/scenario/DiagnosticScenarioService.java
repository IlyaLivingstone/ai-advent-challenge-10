package com.ilyalivingstone.aiadvent.day20.orchestration.scenario;

import com.ilyalivingstone.aiadvent.day20.SecretRedactor;
import com.ilyalivingstone.aiadvent.day20.orchestration.config.McpServerNames;
import com.ilyalivingstone.aiadvent.day20.orchestration.config.OrchestrationProperties;
import com.ilyalivingstone.aiadvent.day20.orchestration.mcp.McpConnectionState;
import com.ilyalivingstone.aiadvent.day20.orchestration.OrchestrationManager;
import com.ilyalivingstone.aiadvent.day20.orchestration.mcp.ToolCallOutcome;
import com.ilyalivingstone.aiadvent.day20.orchestration.mcp.ToolTraceStore;
import jakarta.annotation.PostConstruct;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.Instant;
import java.util.ArrayList;
import java.util.HexFormat;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.atomic.AtomicBoolean;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;
import tools.jackson.databind.json.JsonMapper;

/**
 * Детерминированный длинный сценарий через все три MCP-сервера.
 *
 * <p>Выполняется только через публичный {@link OrchestrationManager#callTool}: никаких
 * прямых вызовов Java-сервисов домена. Порядок шагов зависимый:
 * projects search → projects get_project → crm get_customer →
 * crm get_customer_tickets → filesystem write_file → filesystem read_file.
 * Первый неуспешный шаг останавливает сценарий, данные не выдумываются.</p>
 */
@Service
public class DiagnosticScenarioService {

    private static final Logger log = LoggerFactory.getLogger(DiagnosticScenarioService.class);

    private static final String P_SEARCH = "mcp__projects__search";
    private static final String P_GET_PROJECT = "mcp__projects__get_project";
    private static final String C_GET_CUSTOMER = "mcp__crm__get_customer";
    private static final String C_GET_TICKETS = "mcp__crm__get_customer_tickets";
    private static final String F_WRITE = "mcp__filesystem__write_file";
    private static final String F_READ = "mcp__filesystem__read_file";

    private final OrchestrationManager orchestrator;
    private final ToolTraceStore traceStore;
    private final OrchestrationProperties properties;
    private final JsonMapper jsonMapper;
    private final AtomicBoolean running = new AtomicBoolean();

    public DiagnosticScenarioService(OrchestrationManager orchestrator,
                                     ToolTraceStore traceStore,
                                     OrchestrationProperties properties,
                                     JsonMapper jsonMapper) {
        this.orchestrator = orchestrator;
        this.traceStore = traceStore;
        this.properties = properties;
        this.jsonMapper = jsonMapper;
    }

    @PostConstruct
    public void prepareReportDirectory() {
        createReportDirectory();
    }

    /** Запуск сценария; одновременно допускается только один запуск. */
    public ScenarioResult run(String modeValue) {
        ScenarioMode mode = ScenarioMode.parse(modeValue);
        if (!running.compareAndSet(false, true)) {
            throw new ScenarioConflictException("Сценарий уже выполняется");
        }
        try {
            return execute(mode);
        } finally {
            running.set(false);
        }
    }

    private ScenarioResult execute(ScenarioMode mode) {
        Instant startedAt = Instant.now();
        long startedNanos = System.nanoTime();
        List<ScenarioStep> steps = new ArrayList<>();
        Map<String, Object> preflight = null;

        if (mode == ScenarioMode.FAILURE) {
            orchestrator.shutdown(McpServerNames.CRM);
            McpConnectionState state = orchestrator.state(McpServerNames.CRM);
            Map<String, Object> stateView = new LinkedHashMap<>();
            stateView.put(McpServerNames.CRM, state.name());
            preflight = new LinkedHashMap<>();
            preflight.put("shutdown", List.of(McpServerNames.CRM));
            preflight.put("state", stateView);
            if (state != McpConnectionState.CLOSED) {
                return result(mode, startedAt, startedNanos, false, "crm:shutdown_failed",
                        "Не удалось закрыть соединение crm: state=" + state, preflight, steps, null);
            }
        }

        // Шаг 1: поиск проекта.
        ToolCallOutcome search = call(P_SEARCH, args("query", "CRM", "limit", 3), steps);
        if (!search.ok()) {
            return result(mode, startedAt, startedNanos, false, stopReason(search), null,
                    preflight, steps, null);
        }
        Map<String, Object> searchData = data(search);
        Map<String, Object> projectRef = firstProject(searchData);
        String projectId = string(projectRef, "id");
        if (projectId == null) {
            return result(mode, startedAt, startedNanos, false, "projects:search:unexpected_result",
                    "В результате search нет projects[0].id", preflight, steps, null);
        }

        // Шаг 2: карточка проекта → customerId.
        ToolCallOutcome projectOutcome = call(P_GET_PROJECT,
                args("projectId", projectId), steps);
        if (!projectOutcome.ok()) {
            return result(mode, startedAt, startedNanos, false, stopReason(projectOutcome), null,
                    preflight, steps, null);
        }
        Map<String, Object> project = map(data(projectOutcome).get("project"));
        String customerId = string(project, "customerId");
        if (project == null || customerId == null) {
            return result(mode, startedAt, startedNanos, false,
                    "projects:get_project:unexpected_result",
                    "В результате get_project нет project.customerId", preflight, steps, null);
        }

        // Шаг 3: клиент CRM.
        ToolCallOutcome customerOutcome = call(C_GET_CUSTOMER,
                args("customerId", customerId), steps);
        if (!customerOutcome.ok()) {
            return result(mode, startedAt, startedNanos, false, stopReason(customerOutcome), null,
                    preflight, steps, null);
        }
        Map<String, Object> customer = map(data(customerOutcome).get("customer"));
        String resolvedCustomerId = string(customer, "id");
        if (customer == null || resolvedCustomerId == null) {
            return result(mode, startedAt, startedNanos, false, "crm:get_customer:unexpected_result",
                    "В результате get_customer нет customer.id", preflight, steps, null);
        }

        // Шаг 4: тикеты клиента.
        ToolCallOutcome ticketsOutcome = call(C_GET_TICKETS,
                args("customerId", resolvedCustomerId), steps);
        if (!ticketsOutcome.ok()) {
            return result(mode, startedAt, startedNanos, false, stopReason(ticketsOutcome), null,
                    preflight, steps, null);
        }
        List<Map<String, Object>> tickets = ticketList(data(ticketsOutcome));
        if (tickets == null) {
            return result(mode, startedAt, startedNanos, false,
                    "crm:get_customer_tickets:unexpected_result",
                    "В результате get_customer_tickets нет tickets[]", preflight, steps, null);
        }

        // Шаг 5: запись отчёта через filesystem MCP.
        String reportJson = buildReportJson(project, customer, tickets);
        Path reportPath = properties.reportPath();
        try {
            Path parent = reportPath.getParent();
            if (parent != null) {
                Files.createDirectories(parent);
            }
        } catch (IOException error) {
            return result(mode, startedAt, startedNanos, false, "filesystem:write_file:io_error",
                    "Не удалось создать каталог отчёта: " + error.getMessage(), preflight, steps, null);
        }
        Map<String, Object> writeArgs = new LinkedHashMap<>();
        writeArgs.put("path", reportPath.toString());
        writeArgs.put("content", reportJson);
        ToolCallOutcome writeOutcome = call(F_WRITE, writeArgs, steps);
        if (!writeOutcome.ok()) {
            return result(mode, startedAt, startedNanos, false, stopReason(writeOutcome), null,
                    preflight, steps, null);
        }

        // Шаг 6: фактическое чтение записанного файла.
        ToolCallOutcome readOutcome = call(F_READ, args("path", reportPath.toString()), steps);
        if (!readOutcome.ok()) {
            ScenarioReport report = fileReport(reportPath, reportJson, false, null);
            return result(mode, startedAt, startedNanos, false, stopReason(readOutcome), null,
                    preflight, steps, report);
        }
        ScenarioReport report = verifyReport(reportPath, reportJson, readOutcome.text());
        if (!report.verified()) {
            return result(mode, startedAt, startedNanos, false, "filesystem:read_file:mismatch",
                    "Прочитанное содержимое не совпадает с записанным отчётом", preflight, steps,
                    report);
        }
        log.info("scenario mode={} ok=true steps={} report={}", mode.value(), steps.size(),
                reportPath);
        return result(mode, startedAt, startedNanos, true, null, null, preflight, steps, report);
    }

    private ToolCallOutcome call(String tool, Map<String, Object> arguments, List<ScenarioStep> steps) {
        ToolCallOutcome outcome = orchestrator.callTool(tool, arguments);
        Map<String, Object> entry = traceStore.record(outcome, "scenario", null, steps.size() + 1);
        steps.add(ScenarioStep.from(entry));
        return outcome;
    }

    private ScenarioResult result(ScenarioMode mode, Instant startedAt, long startedNanos,
                                  boolean ok, String stopReason, String error,
                                  Map<String, Object> preflight, List<ScenarioStep> steps,
                                  ScenarioReport report) {
        Instant finishedAt = Instant.now();
        long durationMs = Math.max(0, (System.nanoTime() - startedNanos) / 1_000_000L);
        Map<String, String> servers = new LinkedHashMap<>();
        for (String name : List.of(McpServerNames.PROJECTS, McpServerNames.CRM,
                McpServerNames.FILESYSTEM)) {
            servers.put(name, orchestrator.state(name).name());
        }
        return new ScenarioResult(mode.value(), ok, stopReason,
                error == null ? null : SecretRedactor.redactText(error),
                startedAt.toString(), finishedAt.toString(), durationMs, preflight, servers,
                List.copyOf(steps), report);
    }

    private static String stopReason(ToolCallOutcome outcome) {
        return outcome.server() + ":" + outcome.tool() + ":"
                + (outcome.unavailable() ? "unavailable" : "isError");
    }

    private static Map<String, Object> args(Object... pairs) {
        Map<String, Object> arguments = new LinkedHashMap<>();
        for (int index = 0; index + 1 < pairs.length; index += 2) {
            arguments.put(String.valueOf(pairs[index]), pairs[index + 1]);
        }
        return arguments;
    }

    @SuppressWarnings("unchecked")
    private Map<String, Object> data(ToolCallOutcome outcome) {
        if (outcome.structuredContent() != null) {
            return outcome.structuredContent();
        }
        String text = outcome.text();
        if (text == null || text.isBlank()) {
            return Map.of();
        }
        try {
            Object parsed = jsonMapper.readValue(text, Map.class);
            return parsed instanceof Map<?, ?> map ? (Map<String, Object>) map : Map.of();
        } catch (RuntimeException error) {
            log.warn("Не удалось разобрать text результата {}: {}", outcome.namespacedName(),
                    error.getMessage());
            return Map.of();
        }
    }

    @SuppressWarnings("unchecked")
    private static Map<String, Object> map(Object value) {
        return value instanceof Map<?, ?> map ? (Map<String, Object>) map : null;
    }

    private static Map<String, Object> firstProject(Map<String, Object> data) {
        Object value = data.get("projects");
        if (!(value instanceof List<?> list) || list.isEmpty()) {
            return null;
        }
        return map(list.get(0));
    }

    @SuppressWarnings("unchecked")
    private static List<Map<String, Object>> ticketList(Map<String, Object> data) {
        Object value = data.get("tickets");
        if (!(value instanceof List<?> list)) {
            return null;
        }
        List<Map<String, Object>> tickets = new ArrayList<>();
        for (Object item : list) {
            Map<String, Object> ticket = map(item);
            if (ticket != null) {
                tickets.add(ticket);
            }
        }
        return tickets;
    }

    private static String string(Map<String, Object> map, String field) {
        if (map == null) {
            return null;
        }
        Object value = map.get(field);
        if (value == null) {
            return null;
        }
        String text = String.valueOf(value).strip();
        return text.isEmpty() ? null : text;
    }

    private String buildReportJson(Map<String, Object> project, Map<String, Object> customer,
                                   List<Map<String, Object>> tickets) {
        Map<String, Object> projectView = new LinkedHashMap<>();
        projectView.put("id", project.get("id"));
        projectView.put("name", project.get("name"));
        projectView.put("status", project.get("status"));
        projectView.put("customerId", project.get("customerId"));

        Map<String, Object> customerView = new LinkedHashMap<>();
        customerView.put("id", customer.get("id"));
        customerView.put("name", customer.get("name"));
        customerView.put("contact", customer.get("contact"));
        customerView.put("plan", customer.get("plan"));
        customerView.put("status", customer.get("status"));

        int open = 0;
        int pending = 0;
        int closed = 0;
        List<Map<String, Object>> items = new ArrayList<>();
        for (Map<String, Object> ticket : tickets) {
            String status = string(ticket, "status");
            if (status != null) {
                switch (status.toLowerCase(Locale.ROOT)) {
                    case "open" -> open++;
                    case "pending" -> pending++;
                    case "closed" -> closed++;
                    default -> {
                        // неизвестный статус не выдумываем в счётчиках
                    }
                }
            }
            Map<String, Object> item = new LinkedHashMap<>();
            item.put("id", ticket.get("id"));
            item.put("subject", ticket.get("subject"));
            item.put("status", ticket.get("status"));
            item.put("priority", ticket.get("priority"));
            items.add(item);
        }
        Map<String, Object> ticketsView = new LinkedHashMap<>();
        ticketsView.put("count", tickets.size());
        ticketsView.put("open", open);
        ticketsView.put("pending", pending);
        ticketsView.put("closed", closed);
        ticketsView.put("items", items);

        Map<String, Object> report = new LinkedHashMap<>();
        report.put("scenario", "day20-diagnostic-normal");
        report.put("project", projectView);
        report.put("customer", customerView);
        report.put("tickets", ticketsView);
        report.put("tools", List.of(P_SEARCH, P_GET_PROJECT, C_GET_CUSTOMER, C_GET_TICKETS, F_WRITE));
        return writeJson(report) + "\n";
    }

    private ScenarioReport verifyReport(Path path, String expected, String readText) {
        ScenarioReport file = fileReport(path, expected, false, readText);
        if (!file.exists()) {
            return file;
        }
        String trimmed = expected.strip();
        boolean readMatches = readText != null
                && (readText.strip().equals(trimmed) || readText.contains(trimmed));
        boolean digestMatches = file.sha256() != null && file.sha256().equals(sha256(expected));
        return new ScenarioReport(file.path(), true, file.size(), file.sha256(),
                readMatches && digestMatches, file.content());
    }

    private ScenarioReport fileReport(Path path, String expected, boolean verified, String readText) {
        boolean exists = Files.isRegularFile(path);
        long size = 0;
        String sha = null;
        String content = null;
        if (exists) {
            try {
                content = Files.readString(path, StandardCharsets.UTF_8);
                size = Files.size(path);
                sha = sha256(content);
            } catch (IOException error) {
                log.warn("Не удалось прочитать отчёт {}: {}", path, error.getMessage());
            }
        }
        if (!verified) {
            verified = exists && content != null && expected.strip().equals(content.strip())
                    && readText != null && expected.strip().equals(readText.strip());
        }
        return new ScenarioReport(path.toString(), exists, size, sha, verified, content);
    }

    private void createReportDirectory() {
        try {
            Files.createDirectories(properties.reportDir());
        } catch (IOException error) {
            log.warn("Не удалось создать каталог отчёта {}: {}", properties.reportDir(),
                    error.getMessage());
        }
    }

    private String writeJson(Object value) {
        try {
            return jsonMapper.writeValueAsString(value);
        } catch (RuntimeException error) {
            throw new IllegalStateException("Не удалось сериализовать отчёт: " + error.getMessage(),
                    error);
        }
    }

    private static String sha256(String content) {
        try {
            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            return HexFormat.of().formatHex(
                    digest.digest(content.getBytes(StandardCharsets.UTF_8)));
        } catch (NoSuchAlgorithmException error) {
            return null;
        }
    }

    /** Используется в тестах/health для проверки занятости сценария. */
    public boolean busy() {
        return running.get();
    }
}
