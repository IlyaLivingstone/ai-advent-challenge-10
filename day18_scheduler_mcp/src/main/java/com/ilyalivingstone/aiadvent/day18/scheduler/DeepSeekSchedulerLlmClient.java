package com.ilyalivingstone.aiadvent.day18.scheduler;

import com.ilyalivingstone.aiadvent.day18.AgentLlmClient;
import com.ilyalivingstone.aiadvent.day18.LlmTurn;
import com.ilyalivingstone.aiadvent.day18.ToolDefinition;
import java.util.List;
import java.util.Map;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

/** Реализация LLM-клиента планировщика поверх существующего AgentLlmClient. */
@Component
public class DeepSeekSchedulerLlmClient implements SchedulerLlmClient {

    private final AgentLlmClient llmClient;
    private final String model;

    public DeepSeekSchedulerLlmClient(AgentLlmClient llmClient,
                                      @Value("${app.deepseek.model:deepseek-flash}") String model) {
        this.llmClient = llmClient;
        this.model = model;
    }

    @Override
    public LlmTurn chat(List<Map<String, Object>> messages, List<ToolDefinition> tools) {
        return llmClient.chat(messages, tools == null ? List.of() : tools);
    }

    @Override
    public String model() {
        return model;
    }
}
