package com.ilyalivingstone.aiadvent.day19.composition;

import com.ilyalivingstone.aiadvent.day19.AgentLlmClient;
import com.ilyalivingstone.aiadvent.day19.AgentSession;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.springframework.stereotype.Component;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/** Локальные инструменты агента для входа в сохранённый pipeline. */
@Component
public class CompositionAgentTools {

    private final PipelineDefinitionStore definitions;
    private final PipelineOrchestrator orchestrator;
    private final JsonMapper jsonMapper;

    public CompositionAgentTools(PipelineDefinitionStore definitions, PipelineOrchestrator orchestrator,
                                 JsonMapper jsonMapper) {
        this.definitions = definitions;
        this.orchestrator = orchestrator;
        this.jsonMapper = jsonMapper;
    }

    public Map<String, Object> listPipelines() {
        Object views = jsonMapper.convertValue(definitions.views(), List.class);
        Map<String, Object> payload = new LinkedHashMap<>();
        payload.put("count", definitions.count());
        payload.put("definitions", views);
        Map<String, Object> result = new LinkedHashMap<>();
        result.put("ok", true);
        result.put("isError", false);
        result.putAll(payload);
        result.put("structuredContent", payload);
        return result;
    }

    public Map<String, Object> runPipeline(JsonNode args) {
        return runPipeline(args, null);
    }

    public Map<String, Object> runPipeline(JsonNode args,
                                           org.springframework.web.servlet.mvc.method.annotation.SseEmitter emitter) {
        String definitionId = args.path("definitionId").asText("");
        String input = args.path("input").asText("");
        try {
            if (definitionId.isBlank()) {
                throw new PipelineValidationException("definitionId обязателен");
            }
            PipelineRunResult run = orchestrator.execute(definitionId, input);
            Map<String, Object> structured = jsonMapper.convertValue(run, Map.class);
            Map<String, Object> mapped = new LinkedHashMap<>();
            mapped.put("ok", run.ok());
            mapped.put("isError", !run.ok());
            mapped.put("structuredContent", structured);
            mapped.put("result", structured);
            mapped.put("text", run.status());
            return mapped;
        } catch (PipelineValidationException | PipelineNotFoundException error) {
            Map<String, Object> mapped = new LinkedHashMap<>();
            mapped.put("ok", false);
            mapped.put("isError", true);
            mapped.put("error", error.getMessage());
            return mapped;
        }
    }
}
