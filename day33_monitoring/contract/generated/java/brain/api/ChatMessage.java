// Generated from contract/openapi.json. Do not edit.
package brain.api;

import java.util.*;
import jakarta.validation.constraints.*;

public record ChatMessage(
    @NotNull UUID threadId,
    @NotNull String role,
    @NotNull String text,
    @NotNull List<Citation> citations,
    @NotNull java.time.Instant createdAt
) {}
