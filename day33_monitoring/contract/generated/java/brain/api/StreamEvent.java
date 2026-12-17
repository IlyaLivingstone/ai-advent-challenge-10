// Generated from contract/openapi.json. Do not edit.
package brain.api;

import java.util.*;
import jakarta.validation.constraints.*;

public record StreamEvent(
    @NotNull EventType type,
    String text,
    Citation citation,
    Long cursor
) {}
