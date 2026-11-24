package com.ilyalivingstone.aiadvent.day17.crm;

import java.util.LinkedHashMap;
import java.util.Map;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.RestControllerAdvice;

/** Единый JSON-формат ошибок mock CRM API: error, code и контекст. */
@RestControllerAdvice
public class CrmExceptionHandler {

    @ExceptionHandler(CrmNotFoundException.class)
    public ResponseEntity<Map<String, Object>> notFound(CrmNotFoundException error) {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("error", error.getMessage());
        body.put("code", "CUSTOMER_NOT_FOUND");
        body.put("customerId", error.customerId());
        return ResponseEntity.status(HttpStatus.NOT_FOUND).body(body);
    }

    @ExceptionHandler(CrmValidationException.class)
    public ResponseEntity<Map<String, Object>> invalid(CrmValidationException error) {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("error", error.getMessage());
        body.put("code", "INVALID_ARGUMENT");
        return ResponseEntity.badRequest().body(body);
    }
}
