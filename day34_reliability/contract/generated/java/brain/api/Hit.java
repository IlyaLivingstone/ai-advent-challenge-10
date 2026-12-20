// Generated from contract/openapi.json. Do not edit.
package brain.api;

import java.util.*;
import jakarta.validation.constraints.*;

public record Hit(
    @NotNull UUID id,
    @NotNull String title,
    @NotNull String excerpt,
    @NotNull Double score
) {}
