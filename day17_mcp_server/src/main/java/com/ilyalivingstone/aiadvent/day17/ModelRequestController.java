package com.ilyalivingstone.aiadvent.day17;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/**
 * Доступ к безопасному логу фактических запросов к модели: список метаданных и
 * полное redacted-тело конкретного запроса для API/UI.
 */
@RestController
@RequestMapping("/api/model-requests")
public class ModelRequestController {

    private final ModelRequestLog requestLog;

    public ModelRequestController(ModelRequestLog requestLog) {
        this.requestLog = requestLog;
    }

    @GetMapping
    public Map<String, Object> list(@RequestParam(required = false) String sessionId,
                                    @RequestParam(defaultValue = "20") int limit) {
        Map<String, Object> view = new LinkedHashMap<>();
        view.put("enabled", requestLog.enabled());
        view.put("file", requestLog.filePath());
        view.put("count", requestLog.size());
        view.put("requests", requestLog.list(sessionId, limit));
        return view;
    }

    @GetMapping("/{id}")
    public ResponseEntity<ModelRequestLog.ModelRequestView> get(@PathVariable String id) {
        Optional<ModelRequestLog.ModelRequestView> view = requestLog.find(id);
        return view.map(ResponseEntity::ok).orElseGet(() -> ResponseEntity.notFound().build());
    }

    @GetMapping("/latest")
    public ResponseEntity<ModelRequestLog.ModelRequestView> latest(@RequestParam(required = false) String sessionId) {
        List<ModelRequestLog.ModelRequestSummary> summaries = requestLog.list(sessionId, 1);
        if (summaries.isEmpty()) {
            return ResponseEntity.noContent().build();
        }
        return requestLog.find(summaries.getFirst().id())
                .map(ResponseEntity::ok)
                .orElseGet(() -> ResponseEntity.notFound().build());
    }
}
