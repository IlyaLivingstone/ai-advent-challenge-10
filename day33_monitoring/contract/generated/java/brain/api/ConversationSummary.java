// Generated from contract/openapi.json. Do not edit.
package brain.api;

import java.util.*;
import jakarta.validation.constraints.*;

public record ConversationSummary(
    @NotNull UUID threadId,
    @NotNull String title,
    @NotNull java.time.Instant updatedAt
) {}
