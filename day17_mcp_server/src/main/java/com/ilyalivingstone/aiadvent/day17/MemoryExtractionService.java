package com.ilyalivingstone.aiadvent.day17;

import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.springframework.stereotype.Service;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/**
 * Автоизвлечение памяти из сообщения. Модель предлагает key-value пары, но
 * канонический ключ, правило REPLACE/APPEND/DELETE_ON_DONE и разрешение конфликта
 * выполняет код ({@link MemoryStore} + {@link MemoryRuleRegistry}). Поэтому
 * извлечённые факты не могут добавить новое значение рядом со старым.
 */
@Service
public class MemoryExtractionService {
    private final AgentLlmClient client;
    private final MemoryStore store;
    private final MemoryRuleStore rules;
    private final MemoryHeuristicExtractor heuristic;
    private final MemoryRuleRegistry registry;
    private final JsonMapper jsonMapper;

    public MemoryExtractionService(AgentLlmClient client, MemoryStore store,
                                   MemoryRuleStore rules, MemoryHeuristicExtractor heuristic,
                                   MemoryRuleRegistry registry, JsonMapper jsonMapper) {
        this.client = client;
        this.store = store;
        this.rules = rules;
        this.heuristic = heuristic;
        this.registry = registry;
        this.jsonMapper = jsonMapper;
    }

    public void extract(AgentSession session, String userMessage) {
        if (userMessage == null || userMessage.isBlank()) {
            return;
        }
        Map<String, String> extractedWorking = new LinkedHashMap<>();
        Map<String, String> extractedLong = new LinkedHashMap<>();

        try {
            Map<String, String> existingWorking = session.working();
            Map<String, String> existingLong = store.longTerm();
            Map<String, String> rulesMap = rules.rules();
            String prompt = """
                    Разложи сообщение пользователя по двум слоям памяти.

                    WORKING — данные текущей задачи: текущая цель, релиз/этап, следующий шаг,
                    текущий артефакт, дедлайн и ограничения именно этой задачи.
                    Если в сообщении есть текущая задача — в working должна быть хотя бы одна запись.

                    LONG_TERM — устойчивые данные: имя, роль, проект, платформа, команда,
                    принятые решения, долговременные ограничения и предпочтения.
                    Не сохраняй в long_term текущий этап, следующий шаг и дедлайн конкретной задачи.

                    Правила пользователя:
                    WORKING: %s
                    LONG_TERM: %s

                    Уже сохранено (только актуальные значения):
                    WORKING:
                    %s
                    LONG_TERM:
                    %s

                    Новое сообщение:
                    %s

                    Верни строго JSON:
                    {"working": {"ключ": "значение"}, "longTerm": {"ключ": "значение"}}
                    Ключи можно писать по-русски: код сам приведёт их к каноническим и разрешит
                    конфликты по правилам REPLACE/APPEND/DELETE_ON_DONE. Не повторяй неизменённые
                    записи. Если для слоя нечего добавить — {}.
                    """.formatted(rulesMap.get("WORKING"), rulesMap.get("LONG_TERM"),
                    format(existingWorking), format(existingLong), userMessage);
            var turn = client.chat(List.of(
                    Map.of("role", "system", "content",
                            "Ты раскладываешь информацию по слоям памяти и отвечаешь только JSON."),
                    Map.of("role", "user", "content", prompt)
            ), List.of());
            String content = turn.reply().content();
            if (content != null && !content.isBlank()) {
                content = content.replace("```json", "").replace("```", "").strip();
                JsonNode root = jsonMapper.readTree(content);
                if (root.isObject()) {
                    extractedWorking.putAll(entries(root.path("working")));
                    extractedLong.putAll(entries(root.path("longTerm")));
                }
            }
        } catch (RuntimeException ignored) {
            // Модель недоступна или вернула мусор: детерминированные факты всё равно применим.
        }

        // Детерминированный слой применяется после модели: явно сформулированное
        // пользователем изменение имеет приоритет над вольным пересказом модели.
        extractedLong.putAll(heuristic.extractLongTerm(userMessage));

        try {
            boolean done = session.taskState() != null && session.taskState().stage().isDone();
            if (done) {
                // Задача завершена: рабочая память и временные факты больше не наполняются.
                // Новые сообщения после done не должны «оживлять» очищенный lifecycle.
                session.working().clear();
                extractedWorking.clear();
                extractedLong.entrySet().removeIf(entry ->
                        registry.policyFor(entry.getKey()) == MemoryPolicy.DELETE_ON_DONE);
            }
            if (!done && session.workingEnabled() && !extractedWorking.isEmpty()) {
                extractedWorking.forEach((key, value) -> {
                    String canonical = canonicalWorkingKey(key);
                    String existing = session.working().keySet().stream()
                            .filter(candidate -> candidate.equalsIgnoreCase(canonical))
                            .findFirst().orElse(null);
                    if (existing != null) session.working().remove(existing);
                    MemoryRule rule = registry.resolve(canonical);
                    if (!(rule.canonicalKey().startsWith("project.")
                            && (store.longTerm().containsKey(rule.canonicalKey())
                                || extractedLong.keySet().stream()
                                    .map(registry::resolve)
                                    .anyMatch(candidate -> candidate.canonicalKey().equals(rule.canonicalKey()))))) {
                        session.working().put(canonical, value);
                    }
                });
            }
            if (session.longTermEnabled() && !extractedLong.isEmpty()) {
                // После done применяются только REPLACE/APPEND: актуальные долговременные
                // факты можно уточнять, а DELETE_ON_DONE уже очищен и не возвращается.
                store.applyExtracted(extractedLong, "EXTRACT", "автоизвлечение из сообщения", Instant.now());
            }
        } catch (RuntimeException ignored) {
            // извлечение памяти не должно ломать основной запрос
        }
    }

    private String canonicalWorkingKey(String key) {
        return key == null || key.isBlank() ? "task.note" : key.strip();
    }

    private Map<String, String> entries(JsonNode node) {
        Map<String, String> result = new LinkedHashMap<>();
        if (node != null && node.isObject()) {
            node.properties().forEach(entry -> {
                JsonNode value = entry.getValue();
                if (entry.getKey() != null && !entry.getKey().isBlank()
                        && value != null && !value.isNull()) {
                    String text = value.asString();
                    if (text != null && !text.isBlank()) {
                        result.put(entry.getKey(), text);
                    }
                }
            });
        }
        return result;
    }

    private String format(Map<String, String> values) {
        if (values.isEmpty()) return "пусто";
        StringBuilder text = new StringBuilder();
        values.forEach((key, value) -> text.append("- ").append(key).append(": ").append(value).append('\n'));
        return text.toString();
    }
}
