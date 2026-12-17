// Generated from contract/openapi.json. Do not edit.
package brain.api;

import java.util.*;
import jakarta.validation.constraints.*;

public record ConversationEvent(
    @NotNull ConversationEventType type,
    String text,
    AgentStep step,
    Citation citation,
    AgentReply reply
) {}
