// Generated from contract/openapi.json. Do not edit.
package brain.api;

import java.util.*;
import jakarta.validation.constraints.*;

public record SynapseNote(
    @NotNull UUID noteId,
    @NotNull Long version,
    @NotNull @Size(min=1, max=160) String title,
    @Size(min=1, max=80) String category
) {}
