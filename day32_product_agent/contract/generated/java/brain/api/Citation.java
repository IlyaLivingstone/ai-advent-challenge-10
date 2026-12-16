// Generated from contract/openapi.json. Do not edit.
package brain.api;

import java.util.*;
import jakarta.validation.constraints.*;

public record Citation(
    @NotNull UUID id,
    @NotNull Long version,
    @NotNull String title,
    @NotNull String quote
) {}
