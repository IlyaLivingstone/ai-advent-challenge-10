// Generated from contract/openapi.json. Do not edit.
package brain.api;

import java.util.*;
import jakarta.validation.constraints.*;

public record ConversationTurn(
    @NotNull String question,
    @NotNull AgentReply reply,
    @NotNull java.time.Instant createdAt,
    @NotNull Boolean readOnly
) {}
