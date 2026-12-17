// Generated from contract/openapi.json. Do not edit.
package brain.api;

import java.util.*;
import jakarta.validation.constraints.*;

public record AgentReply(
    @NotNull UUID threadId,
    @NotNull AgentStatus status,
    @NotNull String text,
    @NotNull List<AgentStep> steps,
    @NotNull List<Citation> citations,
    AgentProposal proposal,
    UserTask task
) {}
