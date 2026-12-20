// Generated from contract/openapi.json. Do not edit.
package brain.api;

import java.util.*;
import jakarta.validation.constraints.*;

public record Problem(
    @NotNull String code,
    @NotNull String message,
    Note current,
    Integer retryAfterSeconds
) {
    public Problem(String code, String message, Note current) {
        this(code, message, current, null);
    }
}
