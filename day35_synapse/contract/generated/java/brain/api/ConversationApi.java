// Generated from contract/openapi.json. Do not edit.
package brain.api;

import java.util.*;
import jakarta.validation.constraints.*;

import org.springframework.web.bind.annotation.*;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;

public interface ConversationApi {
    @GetMapping(path="/api/v1/conversations", produces="application/json")
    List<ConversationSummary> conversations();

    @GetMapping(path="/api/v1/conversations/{threadId}", produces="application/json")
    List<ConversationTurn> conversationHistory(@PathVariable("threadId") UUID threadId);

    @PostMapping(path="/api/v1/conversations/stream", produces="text/event-stream")
    SseEmitter conversationStream(@RequestHeader(value="X-Synapse-Trace", required=false) String xSynapseTrace, @jakarta.validation.Valid @RequestBody ConversationRequest body);
}
