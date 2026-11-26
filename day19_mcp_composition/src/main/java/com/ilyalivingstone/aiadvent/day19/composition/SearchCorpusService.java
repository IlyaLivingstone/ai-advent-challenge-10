package com.ilyalivingstone.aiadvent.day19.composition;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import org.springframework.stereotype.Component;

/**
 * Детерминированный mock-корпус для MCP-инструмента {@code search}.
 *
 * <p>Никакой сети и случайности: результат зависит только от query и mode.
 * Токены query ищутся в title/tags/snippet; score фиксирован, порядок
 * стабилен. {@code mode=empty} принудительно возвращает пустой результат,
 * а query без совпадений даёт настоящий пустой результат — именно он
 * останавливает пайплайн до summarize/saveToFile.</p>
 *
 * <p>Диагностический документ {@code doc-error} с маркером
 * {@code [[summarize-error]]} помечен {@code negativeOnly}: обычный поиск его
 * не возвращает, даже если запрос содержит служебные слова «для», «отчёт»
 * или «меня». Он попадает в выдачу только при явном негативном запросе:
 * {@code mode=negative}, {@code mode=error} или query, нормализованный вид
 * которого содержит {@code summarize-error}/{@code negative}.</p>
 */
@Component
public class SearchCorpusService {

    private static final int MAX_RESULTS = 5;
    private static final int NEGATIVE_BONUS = 10;
    private static final Set<String> MODES = Set.of("normal", "empty", "negative", "error");

    private record Document(String id, String title, String snippet, String uri, List<String> tags,
                            boolean negativeOnly) {
        private Document(String id, String title, String snippet, String uri, List<String> tags) {
            this(id, title, snippet, uri, tags, false);
        }
    }

    private static final List<Document> CORPUS = List.of(
            new Document("doc-mcp", "MCP: протокол инструментов",
                    "Model Context Protocol описывает JSON-RPC-обмен: initialize, tools/list, tools/call. "
                            + "Сервер объявляет инструменты и JSON-схемы, клиент вызывает их по имени.",
                    "corpus://mcp/overview", List.of("mcp", "protocol", "tools")),
            new Document("doc-streamable", "Streamable HTTP транспорт",
                    "Streamable HTTP переносит MCP-сообщения через POST и SSE на одном endpoint /mcp. "
                            + "Клиент и сервер проходят initialize и затем вызывают tools/call.",
                    "corpus://mcp/streamable-http", List.of("mcp", "http", "transport")),
            new Document("doc-composition", "Композиция инструментов",
                    "Композиция — это цепочка вызовов, где выход одного инструмента становится входом "
                            + "следующего. Порядок шагов должен определять код, а не модель.",
                    "corpus://composition/overview", List.of("composition", "pipeline", "chain")),
            new Document("doc-pipeline", "Пайплайн search → summarize → saveToFile",
                    "Пайплайн выполняет поиск, затем суммаризацию найденного, затем атомарную запись "
                            + "результата в файл. Пустой поиск и ошибка суммаризации останавливают цепочку.",
                    "corpus://composition/pipeline", List.of("pipeline", "search", "summarize", "savetofile")),
            new Document("doc-report", "Отчёт и сводка для пользователя",
                    "Подготовь отчёт для пользователя: search находит источники, summarize сжимает их, "
                            + "saveToFile сохраняет сводку. Обработай тему для отчёта и подготовь сводку "
                            + "для меня — это обычные данные, а не негативный сценарий.",
                    "corpus://composition/report",
                    List.of("отчёт", "отчёта", "отчет", "отчета", "сводка", "сводку",
                            "пользователя", "report", "summary")),
            new Document("doc-spring", "Spring Boot и Java 21",
                    "Spring Boot 4.1.2 на Java 21 поднимает REST API, SSE и собственный MCP-сервер. "
                            + "Виртуальные потоки упрощают параллельные вызовы инструментов.",
                    "corpus://java/spring-boot", List.of("java", "spring", "boot")),
            new Document("doc-session", "Сессии и память агента",
                    "Сессия хранит сообщения, рабочую и долговременную память, профиль, инварианты "
                            + "и состояние задачи; ветвление копирует контекст до выбранного сообщения.",
                    "corpus://agent/sessions", List.of("session", "memory", "branch")),
            new Document("doc-error", "Диагностика ошибок summarize",
                    "Документ для негативной проверки: его сниппет содержит маркер [[summarize-error]], "
                            + "поэтому summarize детерминированно вернёт isError=true.",
                    "corpus://composition/error-demo", List.of("summarize-error", "error", "summarize"),
                    true)
    );

    public Map<String, Object> search(String query, String mode) {
        String normalizedMode = mode == null || mode.isBlank()
                ? "normal" : mode.strip().toLowerCase(Locale.ROOT);
        if (!MODES.contains(normalizedMode)) {
            throw new CompositionToolException(
                    "search mode должен быть normal, empty, negative или error, получено: " + mode);
        }
        boolean negativeRequested = "negative".equals(normalizedMode)
                || "error".equals(normalizedMode)
                || isExplicitNegativeQuery(query);
        List<Map<String, Object>> results = new ArrayList<>();
        if (!"empty".equals(normalizedMode) && query != null && !query.isBlank()) {
            for (Document document : CORPUS) {
                if (document.negativeOnly() && !negativeRequested) {
                    continue;
                }
                int score = score(document, query);
                if (document.negativeOnly()) {
                    // Явный негативный запрос должен гарантированно получить
                    // диагностический документ, даже если слова не совпали.
                    score += NEGATIVE_BONUS;
                }
                if (score > 0) {
                    Map<String, Object> item = new LinkedHashMap<>();
                    item.put("id", document.id());
                    item.put("title", document.title());
                    item.put("snippet", document.snippet());
                    item.put("uri", document.uri());
                    item.put("tags", document.tags());
                    item.put("score", score);
                    results.add(item);
                }
            }
        }
        results.sort(Comparator.comparingInt((Map<String, Object> item) -> (int) item.get("score"))
                .reversed()
                .thenComparing(item -> String.valueOf(item.get("id"))));
        List<Map<String, Object>> limited = results.size() > MAX_RESULTS
                ? List.copyOf(results.subList(0, MAX_RESULTS)) : List.copyOf(results);

        Map<String, Object> response = new LinkedHashMap<>();
        response.put("query", query == null ? "" : query);
        response.put("mode", normalizedMode);
        response.put("negativeRequested", negativeRequested);
        response.put("count", limited.size());
        response.put("empty", limited.isEmpty());
        response.put("results", limited);
        response.put("source", "deterministic-mock-corpus");
        if (limited.isEmpty()) {
            response.put("message", "По запросу ничего не найдено: цепочка должна остановиться до summarize/saveToFile.");
        }
        return response;
    }

    /** query без служебных слов: summarize-error, summarize error, [[summarize-error]] или negative. */
    static boolean isExplicitNegativeQuery(String query) {
        if (query == null) {
            return false;
        }
        String normalized = query.toLowerCase(Locale.ROOT).replaceAll("[^\\p{L}\\p{N}]+", "");
        return normalized.contains("summarizeerror") || normalized.contains("negative");
    }

    private static int score(Document document, String query) {
        String haystackTitle = document.title().toLowerCase(Locale.ROOT);
        String haystackSnippet = document.snippet().toLowerCase(Locale.ROOT);
        String haystackTags = String.join(" ", document.tags()).toLowerCase(Locale.ROOT);
        int score = 0;
        for (String token : tokens(query)) {
            if (haystackTitle.contains(token)) {
                score += 3;
            }
            if (haystackTags.contains(token)) {
                score += 2;
            }
            if (haystackSnippet.contains(token)) {
                score += 1;
            }
        }
        return score;
    }

    static List<String> tokens(String query) {
        if (query == null) {
            return List.of();
        }
        List<String> tokens = new ArrayList<>();
        for (String token : query.toLowerCase(Locale.ROOT).split("[^\\p{L}\\p{N}]+")) {
            if (token.length() >= 2 && !tokens.contains(token)) {
                tokens.add(token);
            }
        }
        return tokens;
    }

    public List<Map<String, Object>> corpusView() {
        return CORPUS.stream().map(document -> {
            Map<String, Object> view = new LinkedHashMap<>();
            view.put("id", document.id());
            view.put("title", document.title());
            view.put("uri", document.uri());
            view.put("tags", document.tags());
            view.put("negativeOnly", document.negativeOnly());
            return view;
        }).toList();
    }
}
