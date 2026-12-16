// Generated from contract/openapi.json. Do not edit.
package brain.api;

import java.util.*;
import jakarta.validation.constraints.*;

public record AgentStep(
    @NotNull String tool,
    @NotNull String summary,
    @NotNull Boolean success
) {}
