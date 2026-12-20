// Generated from contract/openapi.json. Do not edit.
package brain.api;

import java.util.*;
import jakarta.validation.constraints.*;

import org.springframework.web.bind.annotation.*;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;

public interface KnowledgeApi {
    @PostMapping(path="/api/v1/search", produces="application/json")
    List<Hit> search(@jakarta.validation.Valid @RequestBody Search body);

    @GetMapping(path="/api/v1/notes/{id}/related", produces="application/json")
    List<Hit> related(@PathVariable("id") UUID id);

    @PostMapping(path="/api/v1/chat", produces="text/event-stream")
    SseEmitter chat(@jakarta.validation.Valid @RequestBody Question body);

    @GetMapping(path="/api/v1/chat/{threadId}", produces="application/json")
    List<ChatMessage> history(@PathVariable("threadId") UUID threadId);
}
