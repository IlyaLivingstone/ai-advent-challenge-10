// Generated from contract/openapi.json. Do not edit.
package brain.api;

import java.util.*;
import jakarta.validation.constraints.*;

public record StreamEvent(
    @NotNull EventType type,
    String text,
    Citation citation,
    Long cursor,
    String code,
    Integer retryAfterSeconds
) {
    public StreamEvent(EventType type, String text, Citation citation, Long cursor) {
        this(type, text, citation, cursor, null);
    }

    public StreamEvent(EventType type, String text, Citation citation, Long cursor, String code) {
        this(type, text, citation, cursor, code, null);
    }
}
