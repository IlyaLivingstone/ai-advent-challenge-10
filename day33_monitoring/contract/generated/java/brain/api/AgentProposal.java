// Generated from contract/openapi.json. Do not edit.
package brain.api;

import java.util.*;
import jakarta.validation.constraints.*;

public record AgentProposal(
    @NotNull UUID id,
    @NotNull AgentAction action,
    UUID taskId,
    TaskWrite after,
    @NotNull java.time.Instant expiresAt,
    UserTask before,
    List<AgentChange> changes,
    AgentNoteDraft note
) {
    public AgentProposal(UUID id, AgentAction action, UUID taskId, TaskWrite after, java.time.Instant expiresAt, UserTask before) {
        this(id, action, taskId, after, expiresAt, before, null);
    }

    public AgentProposal(UUID id, AgentAction action, UUID taskId, TaskWrite after, java.time.Instant expiresAt, UserTask before, List<AgentChange> changes) {
        this(id, action, taskId, after, expiresAt, before, changes, null);
    }
}
