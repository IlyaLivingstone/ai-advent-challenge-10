// Generated from contract/openapi.json. Do not edit.
package brain.api;

import java.util.*;
import jakarta.validation.constraints.*;

import org.springframework.web.bind.annotation.*;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;

public interface TasksApi {
    @GetMapping(path="/api/v1/tasks", produces="application/json")
    List<UserTask> listTasks();

    @PutMapping(path="/api/v1/tasks/{id}", produces="application/json")
    UserTask putTask(@PathVariable("id") UUID id, @RequestHeader("Idempotency-Key") UUID idempotencyKey, @jakarta.validation.Valid @RequestBody TaskWrite body);

    @DeleteMapping(path="/api/v1/tasks/{id}", produces="application/json")
    Info deleteTask(@PathVariable("id") UUID id, @RequestParam("baseVersion") Long baseVersion, @RequestHeader("Idempotency-Key") UUID idempotencyKey);
}
