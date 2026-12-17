// Generated from contract/openapi.json. Do not edit.
package brain.api;

import java.util.*;
import jakarta.validation.constraints.*;

public record AgentProposal(
    @NotNull UUID id,
    @NotNull AgentAction action,
    @NotNull UUID taskId,
    @NotNull TaskWrite after,
    @NotNull java.time.Instant expiresAt,
    UserTask before
) {}
