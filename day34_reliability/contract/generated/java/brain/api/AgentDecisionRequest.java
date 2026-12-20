// Generated from contract/openapi.json. Do not edit.
package brain.api;

import java.util.*;
import jakarta.validation.constraints.*;

public record AgentDecisionRequest(
    @NotNull UUID threadId,
    @NotNull UUID proposalId,
    @NotNull AgentDecision decision,
    List<UUID> selectedTaskIds,
    AgentNoteEdit noteEdit
) {
    public AgentDecisionRequest(UUID threadId, UUID proposalId, AgentDecision decision) {
        this(threadId, proposalId, decision, null);
    }

    public AgentDecisionRequest(UUID threadId, UUID proposalId, AgentDecision decision, List<UUID> selectedTaskIds) {
        this(threadId, proposalId, decision, selectedTaskIds, null);
    }
}
