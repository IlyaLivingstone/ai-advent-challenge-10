package com.ilyalivingstone.aiadvent.day18;

import java.util.LinkedHashMap;
import java.util.Map;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.RestControllerAdvice;

/** Понятные JSON-ошибки операций с памятью: 400 — валидация, 404 — нет факта, 409 — конфликт timestamp. */
@RestControllerAdvice
public class MemoryExceptionHandler {

    @ExceptionHandler(MemoryException.class)
    public ResponseEntity<Map<String, Object>> handle(MemoryException error) {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("error", error.getMessage());
        body.put("code", error.code());
        body.put("stateChanged", false);
        return ResponseEntity.status(error.statusCode()).body(body);
    }
}
