// Generated from contract/openapi.json. Do not edit.
package brain.api;

import java.util.*;
import jakarta.validation.constraints.*;

public record ConversationEvent(
    @NotNull ConversationEventType type,
    String text,
    AgentStep step,
    Citation citation,
    AgentReply reply,
    String code,
    Integer retryAfterSeconds
) {
    public ConversationEvent(ConversationEventType type, String text, AgentStep step, Citation citation, AgentReply reply) {
        this(type, text, step, citation, reply, null);
    }

    public ConversationEvent(ConversationEventType type, String text, AgentStep step, Citation citation, AgentReply reply, String code) {
        this(type, text, step, citation, reply, code, null);
    }
}
