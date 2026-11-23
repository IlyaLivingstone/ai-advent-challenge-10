package com.ilyalivingstone.aiadvent.day16;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardOpenOption;
import java.time.Instant;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Deque;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicLong;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;
import tools.jackson.databind.json.JsonMapper;

/**
 * Безопасный лог фактических тел запросов к модели.
 *
 * <p>Хранит последние N запросов в памяти (для API/UI) и, если включено,
 * дописывает redacted JSONL-строки в файл. API-ключи и значения, похожие на
 * секреты, маскируются до сохранения; исходное тело нигде не остаётся.</p>
 */
@Component
public class ModelRequestLog {

    private static final Logger log = LoggerFactory.getLogger(ModelRequestLog.class);

    private final JsonMapper jsonMapper;
    private final boolean enabled;
    private final Path file;
    private final int maxEntries;
    private final Deque<ModelRequestView> entries = new ArrayDeque<>();
    private final AtomicLong sequence = new AtomicLong();
    private volatile boolean fileWarningLogged;

    public ModelRequestLog(JsonMapper jsonMapper,
                           @Value("${app.model-log.enabled:true}") boolean enabled,
                           @Value("${app.model-log.file:data/logs/model-requests.jsonl}") String file,
                           @Value("${app.model-log.max-entries:40}") int maxEntries) {
        this.jsonMapper = jsonMapper;
        this.enabled = enabled;
        this.maxEntries = Math.max(1, maxEntries);
        this.file = file == null || file.isBlank() ? null : Path.of(file).toAbsolutePath().normalize();
    }

    public boolean enabled() {
        return enabled;
    }

    public String filePath() {
        return file == null ? null : file.toString();
    }

    public ModelRequestView capture(String sessionId, int round, String requestJson) {
        String id = "req-" + Instant.now().toEpochMilli() + "-" + sequence.incrementAndGet();
        String capturedAt = Instant.now().toString();
        Object parsed = parse(requestJson);
        boolean secretsFound = SecretRedactor.containsSecrets(parsed);
        Object redactedValue = SecretRedactor.redact(parsed);
        Map<String, Object> body;
        if (redactedValue instanceof Map<?, ?> map) {
            body = new LinkedHashMap<>();
            map.forEach((key, value) -> body.put(String.valueOf(key), value));
        } else {
            body = new LinkedHashMap<>();
            body.put("body", redactedValue);
        }
        String model = String.valueOf(body.getOrDefault("model", ""));
        int messageCount = sizeOf(body.get("messages"));
        int toolCount = sizeOf(body.get("tools"));
        ModelRequestView view = new ModelRequestView(
                id, sessionId, round, capturedAt, model, toolCount, messageCount,
                true, secretsFound, body
        );
        if (enabled) {
            synchronized (entries) {
                entries.addFirst(view);
                while (entries.size() > maxEntries) {
                    entries.removeLast();
                }
            }
            appendFile(view);
        }
        return view;
    }

    public List<ModelRequestSummary> list(String sessionId, int limit) {
        int effectiveLimit = Math.max(1, Math.min(limit, maxEntries));
        synchronized (entries) {
            List<ModelRequestSummary> result = new ArrayList<>();
            for (ModelRequestView entry : entries) {
                if (sessionId != null && !sessionId.isBlank()
                        && !sessionId.equals(entry.sessionId())) {
                    continue;
                }
                result.add(new ModelRequestSummary(
                        entry.id(), entry.sessionId(), entry.round(), entry.capturedAt(),
                        entry.model(), entry.toolCount(), entry.messageCount(),
                        entry.redacted(), entry.secretsFound(), entry.request().toString().length()
                ));
                if (result.size() >= effectiveLimit) {
                    break;
                }
            }
            return result;
        }
    }

    public List<ModelRequestView> all() {
        synchronized (entries) {
            return List.copyOf(entries);
        }
    }

    public Optional<ModelRequestView> find(String id) {
        if (id == null) {
            return Optional.empty();
        }
        synchronized (entries) {
            return entries.stream().filter(entry -> id.equals(entry.id())).findFirst();
        }
    }

    public int size() {
        synchronized (entries) {
            return entries.size();
        }
    }

    private Object parse(String requestJson) {
        if (requestJson == null || requestJson.isBlank()) {
            return Map.of();
        }
        try {
            return jsonMapper.readValue(requestJson, Object.class);
        } catch (RuntimeException error) {
            return Map.of("unparsed", SecretRedactor.redactText(requestJson));
        }
    }

    private static int sizeOf(Object value) {
        if (value == null) {
            return 0;
        }
        if (value instanceof List<?> list) {
            return list.size();
        }
        if (value instanceof Map<?, ?> map) {
            return map.size();
        }
        return 0;
    }

    private void appendFile(ModelRequestView view) {
        if (!enabled || file == null) {
            return;
        }
        try {
            Files.createDirectories(file.getParent());
            Map<String, Object> line = new LinkedHashMap<>();
            line.put("id", view.id());
            line.put("sessionId", view.sessionId());
            line.put("round", view.round());
            line.put("capturedAt", view.capturedAt());
            line.put("secretsMasked", view.secretsFound());
            line.put("request", view.request());
            String json = jsonMapper.writeValueAsString(line);
            Files.writeString(file, json + System.lineSeparator(), StandardCharsets.UTF_8,
                    StandardOpenOption.CREATE, StandardOpenOption.APPEND);
        } catch (IOException | RuntimeException error) {
            if (!fileWarningLogged) {
                fileWarningLogged = true;
                log.warn("Не удалось записать model request log в {}: {}", file, error.getMessage());
            }
        }
    }

    /** Полное тело запроса (уже redacted) — для API и UI. */
    public record ModelRequestView(String id, String sessionId, int round, String capturedAt,
                                   String model, int toolCount, int messageCount,
                                   boolean redacted, boolean secretsFound,
                                   Map<String, Object> request) {
    }

    /** Метаданные без тела — для списка в UI. */
    public record ModelRequestSummary(String id, String sessionId, int round, String capturedAt,
                                      String model, int toolCount, int messageCount,
                                      boolean redacted, boolean secretsMasked, int requestBytes) {
    }
}
