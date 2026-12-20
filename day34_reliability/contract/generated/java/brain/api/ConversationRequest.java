// Generated from contract/openapi.json. Do not edit.
package brain.api;

import java.util.*;
import jakarta.validation.constraints.*;

public record ConversationRequest(
    @NotNull UUID threadId,
    @NotNull @Size(min=1, max=4000) String question,
    Filters filters,
    @Size(min=1, max=100) String timeZone,
    Boolean readOnly
) {}
