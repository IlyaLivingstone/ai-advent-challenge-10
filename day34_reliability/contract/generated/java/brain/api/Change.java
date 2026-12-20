// Generated from contract/openapi.json. Do not edit.
package brain.api;

import java.util.*;
import jakarta.validation.constraints.*;

public record Change(
    @NotNull Long cursor,
    @NotNull UUID id,
    @NotNull Long version,
    @NotNull Boolean deleted,
    Note note
) {}
