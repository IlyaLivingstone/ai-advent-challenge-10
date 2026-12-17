// Generated from contract/openapi.json. Do not edit.
package brain.api;

import java.util.*;
import jakarta.validation.constraints.*;

import org.springframework.web.bind.annotation.*;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;

public interface AgentApi {
    @PostMapping(path="/api/v1/agent/turn", produces="application/json")
    AgentReply agentTurn(@jakarta.validation.Valid @RequestBody AgentRequest body);

    @PostMapping(path="/api/v1/agent/decision", produces="application/json")
    AgentReply agentDecision(@jakarta.validation.Valid @RequestBody AgentDecisionRequest body);
}
