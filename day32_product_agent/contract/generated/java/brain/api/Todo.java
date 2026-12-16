// Generated from contract/openapi.json. Do not edit.
package brain.api;

import java.util.*;
import jakarta.validation.constraints.*;

public record Todo(
    @NotNull UUID id,
    @NotNull String text,
    @NotNull Boolean done,
    String dueDate
) {}
