package com.ilyalivingstone.aiadvent.day18.scheduler;

import java.util.LinkedHashMap;
import java.util.Map;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.RestControllerAdvice;

/** Единый JSON-формат ошибок API планировщика. */
@RestControllerAdvice
public class SchedulerExceptionHandler {

    private static final Logger log = LoggerFactory.getLogger(SchedulerExceptionHandler.class);

    @ExceptionHandler(SchedulerValidationException.class)
    public ResponseEntity<Map<String, Object>> validation(SchedulerValidationException error) {
        return response(HttpStatus.BAD_REQUEST, "INVALID_ARGUMENT", error.getMessage());
    }

    @ExceptionHandler(SchedulerNotFoundException.class)
    public ResponseEntity<Map<String, Object>> notFound(SchedulerNotFoundException error) {
        return response(HttpStatus.NOT_FOUND, "NOT_FOUND", error.getMessage());
    }

    @ExceptionHandler(SchedulerConflictException.class)
    public ResponseEntity<Map<String, Object>> conflict(SchedulerConflictException error) {
        return response(HttpStatus.CONFLICT, "CONFLICT", error.getMessage());
    }

    @ExceptionHandler(SchedulerMcpException.class)
    public ResponseEntity<Map<String, Object>> mcp(SchedulerMcpException error) {
        return response(HttpStatus.BAD_GATEWAY, "MCP_ERROR", error.getMessage());
    }

    @ExceptionHandler(SchedulerDataException.class)
    public ResponseEntity<Map<String, Object>> data(SchedulerDataException error) {
        HttpStatus status = error.status() == 400 ? HttpStatus.BAD_REQUEST
                : error.status() == 404 ? HttpStatus.NOT_FOUND
                : error.status() == 409 ? HttpStatus.CONFLICT
                : HttpStatus.BAD_GATEWAY;
        return response(status, error.code(), error.getMessage());
    }

    @ExceptionHandler(IllegalStateException.class)
    public ResponseEntity<Map<String, Object>> state(IllegalStateException error) {
        log.error("Ошибка состояния планировщика: {}", error.getMessage(), error);
        return response(HttpStatus.INTERNAL_SERVER_ERROR, "SCHEDULER_ERROR", error.getMessage());
    }

    private static ResponseEntity<Map<String, Object>> response(HttpStatus status, String code,
                                                                String message) {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("error", message == null ? status.getReasonPhrase() : message);
        body.put("code", code);
        body.put("status", status.value());
        return ResponseEntity.status(status).body(body);
    }
}
