// Generated from contract/openapi.json. Do not edit.
package brain.api;

import java.util.*;
import jakarta.validation.constraints.*;

public record AgentDecisionRequest(
    @NotNull UUID threadId,
    @NotNull UUID proposalId,
    @NotNull AgentDecision decision,
    List<UUID> selectedTaskIds
) {
    public AgentDecisionRequest(UUID threadId, UUID proposalId, AgentDecision decision) {
        this(threadId, proposalId, decision, null);
    }
}
