// Generated from contract/openapi.json. Do not edit.
package brain.api;

import java.util.*;
import jakarta.validation.constraints.*;

import org.springframework.web.bind.annotation.*;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;

public interface NotesApi {
    @GetMapping(path="/api/v1/health", produces="application/json")
    Info health();

    @GetMapping(path="/api/v1/version", produces="application/json")
    Info version();

    @GetMapping(path="/api/v1/notes/{id}", produces="application/json")
    Note getNote(@PathVariable("id") UUID id);

    @PutMapping(path="/api/v1/notes/{id}", produces="application/json")
    Note saveNote(@PathVariable("id") UUID id, @RequestHeader("Idempotency-Key") UUID idempotencyKey, @jakarta.validation.Valid @RequestBody NoteWrite body);

    @DeleteMapping(path="/api/v1/notes/{id}", produces="application/json")
    Change deleteNote(@PathVariable("id") UUID id, @RequestHeader("Idempotency-Key") UUID idempotencyKey, @RequestParam("baseVersion") Long baseVersion);

    @PostMapping(path="/api/v1/notes/{id}/retry", produces="application/json")
    Note retryNote(@PathVariable("id") UUID id, @RequestHeader("Idempotency-Key") UUID idempotencyKey, @RequestParam("baseVersion") Long baseVersion);

    @GetMapping(path="/api/v1/sync", produces="application/json")
    Page sync(@RequestParam("after") Long after);

    @GetMapping(path="/api/v1/events", produces="text/event-stream")
    SseEmitter events();
}
