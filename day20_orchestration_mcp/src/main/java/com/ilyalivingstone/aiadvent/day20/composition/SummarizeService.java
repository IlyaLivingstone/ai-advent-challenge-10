package com.ilyalivingstone.aiadvent.day20.composition;

import com.ilyalivingstone.aiadvent.day20.AgentLlmClient;

import java.time.Instant;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/**
 * MCP-инструмент summarize: обрабатывает только непустые входные данные и
 * детерминированно собирает сводку найденных источников.
 *
 * <p>Входом может быть JSON результата search (тогда извлекаются title,
 * snippet и id) или обычный текст. Маркер {@code [[summarize-error]]} и
 * {@code mode=error} принудительно возвращают isError=true — это нужно для
 * негативной проверки остановки цепочки до saveToFile. Пустой вход также
 * считается ошибкой: выдумывать сводку из ничего нельзя.</p>
 *
 * <p>Сводку может строить LLM, если включено
 * {@code app.composition.summarize.use-llm=true} и задан API-ключ. При
 * отсутствии ключа, отключённом флаге или ошибке LLM используется
 * детерминированная экстрактивная сводка. Порядок шагов пайплайна в любом
 * случае определяет код, а не модель.</p>
 */
@Component
public class SummarizeService {

    private static final Logger log = LoggerFactory.getLogger(SummarizeService.class);
    public static final String FORCE_ERROR_MARKER = "[[summarize-error]]";

    private final JsonMapper jsonMapper;
    private final AgentLlmClient llmClient;
    private final boolean useLlm;
    private final String apiKey;

    public SummarizeService(
            JsonMapper jsonMapper,
            AgentLlmClient llmClient,
            @Value("${app.composition.summarize.use-llm:false}") boolean useLlm,
            @Value("${app.deepseek.api-key:}") String apiKey) {
        this.jsonMapper = jsonMapper;
        this.llmClient = llmClient;
        this.useLlm = useLlm;
        this.apiKey = apiKey;
    }

    public Map<String, Object> summarize(String text, String mode) {
        String normalizedMode = mode == null || mode.isBlank()
                ? "normal" : mode.strip().toLowerCase(Locale.ROOT);
        if (!"normal".equals(normalizedMode) && !"error".equals(normalizedMode)) {
            throw new CompositionToolException(
                    "summarize mode должен быть normal или error, получено: " + mode);
        }
        if ("error".equals(normalizedMode)) {
            throw new CompositionToolException(
                    "summarize: принудительная ошибка mode=error (isError=true, без выдуманного результата)");
        }
        if (text == null || text.isBlank()) {
            throw new CompositionToolException(
                    "summarize: пустой вход. Инструмент обрабатывает только непустые данные.");
        }
        if (text.contains(FORCE_ERROR_MARKER)) {
            throw new CompositionToolException(
                    "summarize: входные данные содержат маркер " + FORCE_ERROR_MARKER
                            + " — детерминированная ошибка второго шага");
        }

        List<Source> sources = extractSources(text);
        String extracted = extractText(text);
        if (extracted.isBlank()) {
            Map<String, Object> empty = new LinkedHashMap<>();
            empty.put("summary", "");
            empty.put("sourceIds", List.of());
            empty.put("sourceCount", 0);
            empty.put("inputChars", text.length());
            empty.put("empty", true);
            empty.put("model", "deterministic-extractive");
            empty.put("generatedAt", Instant.now().toString());
            return empty;
        }

        String deterministic = buildSummary(sources, extracted);
        String summary = deterministic;
        String modelName = "deterministic-extractive";
        boolean llmUsed = false;
        if (useLlm && llmClient != null && apiKey != null && !apiKey.isBlank()) {
            try {
                var turn = llmClient.chat(List.of(
                        Map.of("role", "system", "content",
                                "Ты сжимаешь данные в короткую фактическую сводку. "
                                        + "Не добавляй факты, которых нет во входе. Ответь 2–4 предложениями."),
                        Map.of("role", "user", "content", extracted)
                ), List.of());
                String content = turn.reply().content();
                if (content != null && !content.isBlank()) {
                    summary = content.strip();
                    modelName = "llm";
                    llmUsed = true;
                }
            } catch (RuntimeException error) {
                log.warn("summarize: LLM недоступна, используется детерминированная сводка: {}",
                        error.getMessage());
            }
        }

        Map<String, Object> result = new LinkedHashMap<>();
        result.put("summary", summary);
        result.put("sourceIds", sources.stream().map(Source::id).filter(id -> !id.isBlank()).toList());
        result.put("sourceTitles", sources.stream().map(Source::title).filter(title -> !title.isBlank()).toList());
        result.put("sourceCount", sources.size());
        result.put("inputChars", text.length());
        result.put("empty", false);
        result.put("model", modelName);
        result.put("llmUsed", llmUsed);
        result.put("deterministicSummary", deterministic);
        result.put("generatedAt", Instant.now().toString());
        return result;
    }

    private List<Source> extractSources(String text) {
        List<Source> sources = new ArrayList<>();
        try {
            JsonNode root = jsonMapper.readTree(text);
            JsonNode results = root.path("results");
            if (results.isArray()) {
                for (JsonNode item : results) {
                    sources.add(new Source(
                            item.path("id").asString(""),
                            item.path("title").asString(""),
                            item.path("snippet").asString("")
                    ));
                }
            } else if (root.hasNonNull("summary")) {
                sources.add(new Source("", "Сводка предыдущего шага", root.path("summary").asString("")));
            }
        } catch (RuntimeException ignored) {
            // обычный текст: источники не извлекаются
        }
        return sources;
    }

    private String extractText(String text) {
        try {
            JsonNode root = jsonMapper.readTree(text);
            JsonNode results = root.path("results");
            if (results.isArray() && !results.isEmpty()) {
                StringBuilder builder = new StringBuilder();
                for (JsonNode item : results) {
                    String title = item.path("title").asString("");
                    String snippet = item.path("snippet").asString(item.path("text").asString(""));
                    builder.append(title).append(". ").append(snippet).append('\n');
                }
                return builder.toString().strip();
            }
            if (root.hasNonNull("summary")) {
                return root.path("summary").asString("").strip();
            }
        } catch (RuntimeException ignored) {
            // обычный текст
        }
        return text.strip();
    }

    private static String buildSummary(List<Source> sources, String extracted) {
        if (sources.isEmpty()) {
            String compact = extracted.replaceAll("\\s+", " ").strip();
            if (compact.length() > 480) {
                compact = compact.substring(0, 480) + "…";
            }
            return "Сводка: " + compact;
        }
        StringBuilder summary = new StringBuilder();
        summary.append("Найдено источников: ").append(sources.size()).append(". ");
        int limit = Math.min(3, sources.size());
        for (int index = 0; index < limit; index++) {
            Source source = sources.get(index);
            String snippet = source.snippet().replaceAll("\\s+", " ").strip();
            if (snippet.length() > 220) {
                snippet = snippet.substring(0, 220) + "…";
            }
            summary.append(index + 1).append(") ").append(source.title());
            if (!snippet.isBlank()) {
                summary.append(" — ").append(snippet);
            }
            summary.append(' ');
        }
        return summary.toString().strip();
    }

    private record Source(String id, String title, String snippet) {
    }
}
