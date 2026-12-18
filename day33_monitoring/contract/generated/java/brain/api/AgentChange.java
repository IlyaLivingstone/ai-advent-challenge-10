// Generated from contract/openapi.json. Do not edit.
package brain.api;

import java.util.*;
import jakarta.validation.constraints.*;

public record AgentChange(
    @NotNull AgentAction action,
    @NotNull UUID taskId,
    @NotNull TaskWrite after,
    UserTask before
) {}
