package com.ilyalivingstone.aiadvent.day15;

import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/**
 * Явные операции с типизированной долговременной памятью: факты, журнал,
 * правила, upsert/resolve, удаление и cleanup. Существующие эндпоинты
 * {@code /api/agent/memory} сохранены для панели «Память».
 */
@RestController
@RequestMapping("/api/agent/memory")
public class MemoryController {

    private final AgentService agentService;

    public MemoryController(AgentService agentService) {
        this.agentService = agentService;
    }

    @GetMapping("/facts")
    public Map<String, Object> facts(@RequestParam(defaultValue = "false") boolean activeOnly) {
        List<MemoryFact> facts = agentService.memoryFacts(activeOnly);
        Map<String, Object> result = new LinkedHashMap<>();
        result.put("facts", facts);
        result.put("activeCount", agentService.memoryFacts(true).size());
        result.put("totalCount", agentService.memoryFacts(false).size());
        result.put("policies", agentService.memoryPolicies());
        result.put("storage", agentService.memoryStorage());
        return result;
    }

    @GetMapping("/journal")
    public Map<String, Object> journal(@RequestParam(defaultValue = "50") int limit) {
        List<MemoryJournalEntry> journal = agentService.memoryJournal(limit);
        Map<String, Object> result = new LinkedHashMap<>();
        result.put("journal", journal);
        result.put("limit", limit);
        result.put("returned", journal.size());
        result.put("total", agentService.memoryJournalSize());
        return result;
    }

    @GetMapping("/policies")
    public Map<String, Object> policies() {
        Map<String, Object> result = new LinkedHashMap<>();
        result.put("policies", agentService.memoryPolicies());
        result.put("count", agentService.memoryPolicies().size());
        result.put("rules", agentService.memoryRules());
        return result;
    }

    @GetMapping("/prompt")
    public Map<String, Object> prompt(@RequestParam(required = false) String sessionId) {
        Map<String, Object> result = new LinkedHashMap<>();
        result.put("sessionId", sessionId);
        result.put("prompt", agentService.memoryPromptBlock());
        result.put("facts", agentService.memoryFacts(true));
        return result;
    }

    @PostMapping("/upsert")
    public ResponseEntity<Map<String, Object>> upsert(@RequestBody UpsertRequest request) {
        return upsertInternal(request, true);
    }

    /**
     * Нестрогий вариант upsert: устаревшая запись не меняет состояние, но ответ
     * остаётся 200 со статусом STALE — удобно для UI-сценария конфликтов.
     */
    @PostMapping("/resolve")
    public ResponseEntity<Map<String, Object>> resolve(@RequestBody UpsertRequest request) {
        return upsertInternal(request, false);
    }

    @PostMapping("/delete")
    public ResponseEntity<Map<String, Object>> delete(@RequestBody DeleteRequest request) {
        MemoryStore.DeleteResult result = agentService.deleteMemoryFact(
                request.key(), request.source() == null ? "API" : request.source(),
                request.reason() == null ? "явное удаление факта" : request.reason()
        );
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("status", result.status());
        body.put("removed", result.removed());
        body.put("journal", result.journal());
        body.put("message", result.message());
        body.put("stateChanged", "DELETED".equals(result.status()));
        return ResponseEntity.status("NOT_FOUND".equals(result.status()) ? 404 : 200).body(body);
    }

    @PostMapping("/cleanup")
    public Map<String, Object> cleanup(@RequestBody CleanupRequest request) {
        if (request.sessionId() == null || request.sessionId().isBlank()) {
            throw MemoryException.badRequest("missing-session", "Не указан id сессии для очистки памяти.");
        }
        MemoryStore.CleanupResult result = agentService.cleanupMemory(request.sessionId(), request.reason());
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("status", result.status());
        body.put("deletedFacts", result.deletedFacts());
        body.put("clearedWorkingKeys", result.clearedWorkingKeys());
        body.put("journal", result.journal());
        body.put("reason", result.reason());
        body.put("working", new LinkedHashMap<>(agentService.agentSession(request.sessionId()).working()));
        Object longTerm = agentService.memoryView(request.sessionId()).get("longTerm");
        body.put("longTerm", longTerm);
        return body;
    }

    private ResponseEntity<Map<String, Object>> upsertInternal(UpsertRequest request, boolean strict) {
        MemoryPolicy policy = parsePolicy(request.policy());
        MemoryScope scope = parseScope(request.scope());
        MemoryStore.UpsertResult result = agentService.upsertMemory(new MemoryStore.UpsertCommand(
                request.key(), request.canonicalKey(), request.value(), policy, scope,
                request.source() == null ? "API" : request.source(),
                request.reason() == null ? "явный upsert памяти" : request.reason(),
                request.timestamp()
        ));
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("status", result.status());
        body.put("applied", result.applied());
        body.put("message", result.message());
        body.put("fact", result.fact());
        body.put("previous", result.previous());
        body.put("journal", result.journal());
        body.put("stateChanged", result.applied());
        boolean stale = "STALE".equals(result.status());
        if (stale) {
            body.put("code", "stale-timestamp");
            body.put("error", result.message());
        }
        return ResponseEntity.status(strict && stale ? 409 : 200).body(body);
    }

    private MemoryPolicy parsePolicy(String policy) {
        if (policy == null || policy.isBlank()) {
            return null;
        }
        try {
            return MemoryPolicy.fromCode(policy);
        } catch (IllegalArgumentException error) {
            throw MemoryException.badRequest("unknown-policy", error.getMessage());
        }
    }

    private MemoryScope parseScope(String scope) {
        if (scope == null || scope.isBlank()) {
            return MemoryScope.LONG_TERM;
        }
        try {
            return MemoryScope.fromCode(scope);
        } catch (IllegalArgumentException error) {
            throw MemoryException.badRequest("unknown-scope", error.getMessage());
        }
    }

    public record UpsertRequest(
            String sessionId,
            String key,
            String canonicalKey,
            String value,
            String policy,
            String scope,
            String source,
            String reason,
            Instant timestamp
    ) {
    }

    public record DeleteRequest(String key, String source, String reason) {
    }

    public record CleanupRequest(String sessionId, String reason) {
    }
}
