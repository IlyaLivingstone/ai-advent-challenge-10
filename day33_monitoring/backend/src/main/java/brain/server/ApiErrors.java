package brain.server;

import brain.api.Problem;
import brain.ai.LlmRejection;
import jakarta.validation.ConstraintViolationException;
import org.springframework.dao.DataAccessException;
import org.springframework.http.ResponseEntity;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.http.converter.HttpMessageNotReadableException;
import org.springframework.web.bind.ServletRequestBindingException;
import org.springframework.web.bind.MethodArgumentNotValidException;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.RestControllerAdvice;
import org.springframework.web.method.annotation.MethodArgumentTypeMismatchException;
import org.springframework.web.method.annotation.HandlerMethodValidationException;

@RestControllerAdvice
class ApiErrors {
    private final LlmGuard llm;

    ApiErrors(LlmGuard llm) { this.llm = llm; }

    @ExceptionHandler(ApiFailure.class)
    ResponseEntity<Problem> failure(ApiFailure ex) {
        return ResponseEntity.status(ex.status).body(ex.problem);
    }

    @ExceptionHandler(LlmRejection.class)
    ResponseEntity<Problem> llm(LlmRejection ex) {
        llm.reported(ex, LlmGuard.Channel.http);
        var reply = ResponseEntity.status(ex.reason().status()).contentType(MediaType.APPLICATION_JSON);
        if (ex.retryAfterSeconds() != null) reply.header(HttpHeaders.RETRY_AFTER, ex.retryAfterSeconds().toString());
        return reply.body(new Problem(ex.reason().name(), ex.getMessage(), null, ex.retryAfterSeconds()));
    }

    @ExceptionHandler({HttpMessageNotReadableException.class, MethodArgumentNotValidException.class,
            ServletRequestBindingException.class, MethodArgumentTypeMismatchException.class,
            HandlerMethodValidationException.class, ConstraintViolationException.class})
    ResponseEntity<Problem> invalid(Exception ex) { return failure(ApiFailure.invalid()); }

    @ExceptionHandler(DataAccessException.class)
    ResponseEntity<Problem> databaseUnavailable(DataAccessException ex) { return failure(ApiFailure.unavailable()); }
}
