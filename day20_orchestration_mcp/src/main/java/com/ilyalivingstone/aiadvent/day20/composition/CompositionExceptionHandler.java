package com.ilyalivingstone.aiadvent.day20.composition;

import com.ilyalivingstone.aiadvent.day20.mcp.McpToolCallException;
import com.ilyalivingstone.aiadvent.day20.mcp.McpUnavailableException;
import java.util.LinkedHashMap;
import java.util.Map;
import org.springframework.http.HttpStatus;
import org.springframework.http.converter.HttpMessageNotReadableException;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.RestControllerAdvice;

/** Единые HTTP-ошибки API композиции: 404, 409, 400 и 500 с фактическим текстом. */
@RestControllerAdvice(assignableTypes = CompositionController.class)
public class CompositionExceptionHandler {

    @ExceptionHandler(PipelineNotFoundException.class)
    public ResponseEntity<Map<String, Object>> notFound(PipelineNotFoundException error) {
        return response(HttpStatus.NOT_FOUND, "NOT_FOUND", error.getMessage());
    }

    @ExceptionHandler(PipelineConflictException.class)
    public ResponseEntity<Map<String, Object>> conflict(PipelineConflictException error) {
        return response(HttpStatus.CONFLICT, "VERSION_CONFLICT", error.getMessage());
    }

    @ExceptionHandler(McpUnavailableException.class)
    public ResponseEntity<Map<String, Object>> unavailable(McpUnavailableException error) {
        return response(HttpStatus.SERVICE_UNAVAILABLE, "MCP_UNAVAILABLE", error.getMessage());
    }

    @ExceptionHandler(McpToolCallException.class)
    public ResponseEntity<Map<String, Object>> mcpCallFailed(McpToolCallException error) {
        return response(HttpStatus.BAD_GATEWAY, "MCP_CALL_FAILED", error.getMessage());
    }

    /**
     * Ошибка валидации шага возникает ещё в конструкторе PipelineStep при
     * Jackson-десериализации тела запроса. Без отдельного handler-а она
     * попадала в общий RuntimeException и отдавала 500 COMPOSITION_ERROR.
     */
    @ExceptionHandler(HttpMessageNotReadableException.class)
    public ResponseEntity<Map<String, Object>> unreadableBody(HttpMessageNotReadableException error) {
        return response(HttpStatus.BAD_REQUEST, "INVALID_ARGUMENTS", unreadableMessage(error));
    }

    @ExceptionHandler({PipelineValidationException.class, CompositionToolException.class,
            IllegalArgumentException.class})
    public ResponseEntity<Map<String, Object>> validation(RuntimeException error) {
        return response(HttpStatus.BAD_REQUEST, "INVALID_ARGUMENTS", error.getMessage());
    }

    @ExceptionHandler(RuntimeException.class)
    public ResponseEntity<Map<String, Object>> unexpected(RuntimeException error) {
        return response(HttpStatus.INTERNAL_SERVER_ERROR, "COMPOSITION_ERROR", error.getMessage());
    }

    private static String unreadableMessage(HttpMessageNotReadableException error) {
        Throwable cause = error;
        while (cause != null) {
            if (cause instanceof PipelineValidationException validation
                    && validation.getMessage() != null && !validation.getMessage().isBlank()) {
                return validation.getMessage();
            }
            if (cause instanceof IllegalArgumentException invalid
                    && invalid.getMessage() != null
                    && invalid.getMessage().contains("toolName")) {
                return invalid.getMessage();
            }
            cause = cause.getCause();
        }
        Throwable specific = error.getMostSpecificCause();
        String message = specific == null ? null : specific.getMessage();
        return message == null || message.isBlank()
                ? "Некорректное JSON-тело определения пайплайна" : message;
    }

    private static ResponseEntity<Map<String, Object>> response(HttpStatus status, String code,
                                                                String message) {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("ok", false);
        body.put("code", code);
        body.put("error", message == null || message.isBlank()
                ? status.getReasonPhrase() : message);
        return ResponseEntity.status(status).body(body);
    }
}
