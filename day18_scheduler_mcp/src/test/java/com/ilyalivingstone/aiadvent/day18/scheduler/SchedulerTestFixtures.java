package com.ilyalivingstone.aiadvent.day18.scheduler;

import com.ilyalivingstone.aiadvent.day18.LlmReply;
import com.ilyalivingstone.aiadvent.day18.LlmTurn;
import com.ilyalivingstone.aiadvent.day18.TokenUsage;
import com.ilyalivingstone.aiadvent.day18.ToolCall;
import com.ilyalivingstone.aiadvent.day18.ToolDefinition;
import com.ilyalivingstone.aiadvent.day18.ToolRegistry;
import com.ilyalivingstone.aiadvent.day18.mcp.McpSchemaMapper;
import com.ilyalivingstone.aiadvent.day18.mcp.McpSession;
import com.ilyalivingstone.aiadvent.day18.mcp.McpToolCatalog;
import java.time.Instant;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Queue;
import java.util.concurrent.ConcurrentLinkedQueue;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import tools.jackson.databind.json.JsonMapper;

/** Общие фабрики для unit-тестов планировщика. */
final class SchedulerTestFixtures {

    private SchedulerTestFixtures() {
    }

    static JsonMapper json() {
        return JsonMapper.builder().build();
    }

    static ScheduledTask task(String id, String prompt, ScheduleType type, Long delay, Long rate,
                              String cron, boolean enabled, boolean reportEnabled, String reportCron) {
        Instant now = Instant.parse("2026-11-25T10:00:00Z");
        return new ScheduledTask(id, "Задача " + id, prompt, type, cron, delay, rate,
                "Europe/Moscow", enabled, TaskStatus.IDLE, "", null, null, null, "", "",
                0, 0, 0, reportEnabled, reportCron, "Europe/Moscow", now, now);
    }

    static ScheduledTaskRequest request(String prompt, String type, String cron, Long delay, Long rate,
                                        boolean enabled, String reportCron) {
        return new ScheduledTaskRequest("Тестовая задача", prompt, type, cron, delay, rate,
                "Europe/Moscow", enabled, reportCron != null && !reportCron.isBlank(), reportCron,
                "Europe/Moscow");
    }

    static ToolRegistry toolRegistry(JsonMapper jsonMapper, String... mcpTools) {
        McpToolCatalog catalog = new McpToolCatalog();
        List<McpSession.McpToolDescriptor> descriptors = new ArrayList<>();
        for (String tool : mcpTools) {
            descriptors.add(new McpSession.McpToolDescriptor(tool, "Тестовый MCP-инструмент " + tool,
                    Map.of("type", "object", "properties", Map.of(), "required", List.of())));
        }
        catalog.update("scheduler", McpSchemaMapper.map("scheduler", descriptors, 100));
        return new ToolRegistry(catalog, (name, args) -> Map.of("ok", true), jsonMapper);
    }

    static LlmTurn finalTurn(String content) {
        return new LlmTurn(new LlmReply(content, "", List.of()), "{}", "{}", new TokenUsage(0, 0, 0));
    }

    static LlmTurn toolTurn(String name, String arguments, String content) {
        return new LlmTurn(new LlmReply(content, "",
                List.of(new ToolCall("call-1", name, arguments))), "{}", "{}", new TokenUsage(0, 0, 0));
    }

    static RunRecord run(String taskId, String runId, Instant timestamp, String result) {
        return new RunRecord(runId, taskId, "Задача " + taskId, timestamp, timestamp,
                timestamp.plusSeconds(2), RunStatus.SUCCESS, "prompt", result, "",
                List.of(toolTrace(timestamp)), 2, 2000, "fake-model", "manual");
    }

    static ToolTraceEntry toolTrace(Instant at) {
        return new ToolTraceEntry(at, "mcp__scheduler__get_periodic_data", "get_periodic_data",
                "mcp", Map.of("taskId", "task"), true, null, "{\"temperatureC\":21.5}", 10);
    }
}

/** Фейковый MCP-шлюз: записывает вызовы и отдаёт заготовленные ответы. */
class FakeSchedulerMcpGateway implements SchedulerMcpGateway {

    final List<Call> calls = new CopyOnWriteArrayList<>();
    final List<Map<String, Object>> savedRuns = new CopyOnWriteArrayList<>();
    final List<Map<String, Object>> savedSummaries = new CopyOnWriteArrayList<>();
    volatile List<RunRecord> runsForRead = List.of();
    volatile boolean available = true;

    @Override
    public boolean available() {
        return available;
    }

    @Override
    public List<String> toolNames() {
        return List.of("get_periodic_data", "save_run_result", "read_run_results",
                "save_summary", "read_summary");
    }

    @Override
    public Map<String, Object> call(String remoteTool, Map<String, Object> arguments) {
        calls.add(new Call(remoteTool, arguments == null ? Map.of() : Map.copyOf(arguments)));
        if (remoteTool.endsWith("get_periodic_data")) {
            Map<String, Object> data = new LinkedHashMap<>();
            data.put("source", "mock-sensor-station-7");
            data.put("taskId", arguments == null ? "" : arguments.getOrDefault("taskId", ""));
            data.put("temperatureC", 21.5);
            data.put("state", "NORMAL");
            data.put("anomaly", false);
            return Map.of("ok", true, "isError", false, "structuredContent", data);
        }
        if (remoteTool.endsWith("save_run_result")) {
            savedRuns.add(arguments == null ? Map.of() : Map.copyOf(arguments));
            return Map.of("ok", true, "isError", false, "structuredContent", arguments);
        }
        if (remoteTool.endsWith("read_run_results")) {
            List<Map<String, Object>> runs = runsForRead.stream()
                    .map(run -> SchedulerTestFixtures.json().convertValue(run, Map.class))
                    .map(map -> (Map<String, Object>) map)
                    .toList();
            Map<String, Object> data = new LinkedHashMap<>();
            data.put("count", runs.size());
            data.put("runs", runs);
            data.put("runIds", runsForRead.stream().map(RunRecord::runId).toList());
            return Map.of("ok", true, "isError", false, "structuredContent", data);
        }
        if (remoteTool.endsWith("save_summary")) {
            savedSummaries.add(arguments == null ? Map.of() : Map.copyOf(arguments));
            return Map.of("ok", true, "isError", false, "structuredContent", arguments);
        }
        return Map.of("ok", true, "isError", false);
    }

    List<Call> callsFor(String toolSuffix) {
        return calls.stream().filter(call -> call.tool().endsWith(toolSuffix)).toList();
    }

    record Call(String tool, Map<String, Object> arguments) {
    }
}

/** Скриптованный LLM: отдаёт заранее заданные ходы и запоминает промпты. */
class ScriptedSchedulerLlm implements SchedulerLlmClient {

    final Queue<LlmTurn> turns = new ConcurrentLinkedQueue<>();
    final List<List<Map<String, Object>>> requests = new CopyOnWriteArrayList<>();
    final List<List<ToolDefinition>> toolRequests = new CopyOnWriteArrayList<>();
    volatile RuntimeException failure;
    private final AtomicInteger index = new AtomicInteger();

    ScriptedSchedulerLlm enqueue(LlmTurn turn) {
        turns.add(turn);
        return this;
    }

    @Override
    public LlmTurn chat(List<Map<String, Object>> messages, List<ToolDefinition> tools) {
        requests.add(List.copyOf(messages));
        toolRequests.add(List.copyOf(tools));
        index.incrementAndGet();
        if (failure != null) {
            throw failure;
        }
        LlmTurn turn = turns.poll();
        if (turn == null) {
            return SchedulerTestFixtures.finalTurn("Автономный результат");
        }
        return turn;
    }

    @Override
    public String model() {
        return "fake-model";
    }

    int calls() {
        return index.get();
    }
}

/** LLM, блокирующий первый запуск для проверки запрета overlap. */
class BlockingSchedulerLlm implements SchedulerLlmClient {

    final CountDownLatch entered = new CountDownLatch(1);
    final CountDownLatch release = new CountDownLatch(1);
    final AtomicInteger calls = new AtomicInteger();

    @Override
    public LlmTurn chat(List<Map<String, Object>> messages, List<ToolDefinition> tools) {
        if (calls.incrementAndGet() == 1) {
            entered.countDown();
            try {
                release.await(10, TimeUnit.SECONDS);
            } catch (InterruptedException error) {
                Thread.currentThread().interrupt();
            }
        }
        return SchedulerTestFixtures.finalTurn("ok");
    }

    @Override
    public String model() {
        return "fake-model";
    }
}

/** LLM, который на каждом запуске сначала выбирает MCP-инструмент, затем даёт ответ. */
class ToolCallingSchedulerLlm implements SchedulerLlmClient {

    final AtomicInteger calls = new AtomicInteger();

    @Override
    public LlmTurn chat(List<Map<String, Object>> messages, List<ToolDefinition> tools) {
        int call = calls.incrementAndGet();
        if (call % 2 == 1) {
            return SchedulerTestFixtures.toolTurn("mcp__scheduler__get_periodic_data", "{}", "");
        }
        return SchedulerTestFixtures.finalTurn("Температура в норме");
    }

    @Override
    public String model() {
        return "fake-model";
    }
}
