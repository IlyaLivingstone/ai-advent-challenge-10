package com.ilyalivingstone.aiadvent.day18.scheduler;

import com.ilyalivingstone.aiadvent.day18.LlmTurn;
import com.ilyalivingstone.aiadvent.day18.ToolDefinition;
import java.util.List;
import java.util.Map;

/**
 * LLM-клиент планировщика. Отдельный интерфейс нужен, чтобы unit-тесты
 * проверяли tool-loop и отчёт без сетевого вызова DeepSeek.
 */
public interface SchedulerLlmClient {

    LlmTurn chat(List<Map<String, Object>> messages, List<ToolDefinition> tools);

    String model();
}
