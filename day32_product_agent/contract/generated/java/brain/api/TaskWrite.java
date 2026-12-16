// Generated from contract/openapi.json. Do not edit.
package brain.api;

import java.util.*;
import jakarta.validation.constraints.*;

public record TaskWrite(
    @NotNull Long baseVersion,
    @NotNull @Size(min=1, max=2000) String title,
    @Size(min=0, max=10000) String description,
    String dueDate,
    @NotNull TaskPriority priority,
    @NotNull Boolean done,
    UUID noteId
) {}
