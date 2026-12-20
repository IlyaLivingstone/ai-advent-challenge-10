// Generated from contract/openapi.json. Do not edit.
package brain.api;

import java.util.*;
import jakarta.validation.constraints.*;

public record ChunkRef(
    @NotNull UUID noteId,
    @NotNull Long version,
    @NotNull Integer ordinal
) {}
