package com.ilyalivingstone.aiadvent.day19;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.springframework.http.MediaType;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/**
 * Явные API-команды инвариантов и аудит проверок.
 *
 * <p>Обычный диалог, автоизвлечение памяти и профиль сюда не ходят: только пользователь
 * через панель или прямой вызов API может изменить/активировать/сбросить инвариант.</p>
 */
@RestController
@RequestMapping(path = "/api/agent/invariants", produces = MediaType.APPLICATION_JSON_VALUE)
public class InvariantController {

    private final InvariantService invariants;

    public InvariantController(InvariantService invariants) {
        this.invariants = invariants;
    }

    @GetMapping
    public Map<String, Object> list() {
        List<Invariant> all = invariants.list();
        List<Map<String, Object>> types = java.util.Arrays.stream(InvariantType.values())
                .map(type -> {
                    Map<String, Object> item = new LinkedHashMap<>();
                    item.put("code", type.code());
                    item.put("label", type.label());
                    item.put("guardDescription", type.guardDescription());
                    return item;
                })
                .toList();
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("invariants", all);
        body.put("types", types);
        body.put("activeCount", all.stream().filter(Invariant::active).count());
        body.put("totalCount", all.size());
        body.put("journalEntries", invariants.journalSize());
        body.put("storage", invariants.storageInfo());
        return body;
    }

    @GetMapping("/journal")
    public Map<String, Object> journal(@RequestParam(defaultValue = "50") int limit) {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("journal", invariants.journal(limit));
        body.put("total", invariants.journalSize());
        body.put("storage", invariants.storageInfo());
        return body;
    }

    @GetMapping("/checks")
    public Map<String, Object> checks(@RequestParam(required = false) String sessionId,
                                      @RequestParam(defaultValue = "50") int limit) {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("checks", invariants.checks(sessionId, limit).stream()
                .map(this::checkView)
                .toList());
        body.put("blockedCount", invariants.blockedCount(sessionId));
        return body;
    }

    @PostMapping(path = "/change", consumes = MediaType.APPLICATION_JSON_VALUE)
    public Map<String, Object> change(@RequestBody ChangeRequest request) {
        InvariantStore.ChangeResult result = invariants.change(new InvariantStore.ChangeCommand(
                request.id(), request.expectedVersion(), request.value(), request.active(),
                request.source(), request.note()
        ));
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("status", "updated");
        body.put("invariant", result.invariant());
        body.put("change", result.change());
        body.put("invariants", invariants.list());
        return body;
    }

    @PostMapping(path = "/reset")
    public Map<String, Object> reset(@RequestBody(required = false) ResetRequest request) {
        InvariantStore.ResetResult result = invariants.reset(request == null ? "RESET" : request.source());
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("status", "reset");
        body.put("invariants", result.invariants());
        body.put("changes", result.changes());
        body.put("changed", result.changes().size());
        return body;
    }

    @PostMapping(path = "/check", consumes = MediaType.APPLICATION_JSON_VALUE)
    public Map<String, Object> check(@RequestBody CheckRequest request) {
        if (request.text() == null || request.text().isBlank()) {
            throw InvariantException.badRequest("empty-text", null,
                    "Не передан текст для проверки кодовым guard-ом.");
        }
        InvariantCheck check = invariants.checkAndRecord(
                request.sessionId(), request.phase() == null ? "api" : request.phase(), request.text()
        );
        return checkView(check);
    }

    /**
     * Безопасное представление результата проверки: исходный нарушающий текст
     * и найденные фрагменты остаются в append-only аудите на диске, но не отдаются API.
     */
    private Map<String, Object> checkView(InvariantCheck check) {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("checkId", check.checkId());
        body.put("at", check.at());
        body.put("sessionId", check.sessionId());
        body.put("phase", check.phase());
        body.put("passed", check.passed());
        body.put("violations", check.violations().stream()
                .map(violation -> {
                    Map<String, Object> item = new LinkedHashMap<>();
                    item.put("invariantId", violation.invariantId());
                    item.put("invariantTitle", violation.invariantTitle());
                    item.put("type", violation.type().code());
                    item.put("reason", violation.reason());
                    return item;
                })
                .toList());
        body.put("safeAnswer", check.deliveredAnswer());
        body.put("answerLength", check.answer().length());
        body.put("answerHash", answerHash(check.answer()));
        return body;
    }

    private String answerHash(String answer) {
        try {
            byte[] digest = java.security.MessageDigest.getInstance("SHA-256")
                    .digest(answer.getBytes(java.nio.charset.StandardCharsets.UTF_8));
            StringBuilder hex = new StringBuilder();
            for (int i = 0; i < 8; i++) {
                hex.append(String.format("%02x", digest[i]));
            }
            return hex.toString();
        } catch (java.security.NoSuchAlgorithmException error) {
            return "unavailable";
        }
    }

    public record ChangeRequest(
            String id,
            Integer expectedVersion,
            String value,
            Boolean active,
            String source,
            String note
    ) {
    }

    public record ResetRequest(String source) {
    }

    public record CheckRequest(String text, String sessionId, String phase) {
    }
}
