package com.ilyalivingstone.aiadvent.day18;

import java.util.LinkedHashMap;
import java.util.Map;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.RestControllerAdvice;

/**
 * Понятные JSON-ошибки явных команд инвариантов: 400 — валидация, 404 — неизвестный id,
 * 409 — конфликт версий. В любом случае {@code stateChanged=false}.
 */
@RestControllerAdvice
public class InvariantExceptionHandler {

    @ExceptionHandler(InvariantException.class)
    public ResponseEntity<Map<String, Object>> handle(InvariantException error) {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("error", error.getMessage());
        body.put("code", error.code());
        body.put("invariantId", error.invariantId());
        body.put("expectedVersion", error.expectedVersion());
        body.put("actualVersion", error.actualVersion());
        body.put("stateChanged", false);
        return ResponseEntity.status(error.statusCode()).body(body);
    }
}
