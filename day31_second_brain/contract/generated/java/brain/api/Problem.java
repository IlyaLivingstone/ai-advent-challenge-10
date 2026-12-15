// Generated from contract/openapi.json. Do not edit.
package brain.api;

import java.util.*;
import jakarta.validation.constraints.*;

public record Problem(
    @NotNull String code,
    @NotNull String message,
    Note current
) {}
