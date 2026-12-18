// Generated from contract/openapi.json. Do not edit.
package brain.api;

import java.util.*;
import jakarta.validation.constraints.*;

public record AgentNoteDraft(
    @NotNull UUID id,
    @NotNull @Size(min=1, max=500) String title,
    @NotNull @Size(min=1, max=50000) String text
) {}
