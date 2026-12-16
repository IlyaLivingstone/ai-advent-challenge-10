// Generated from contract/openapi.json. Do not edit.
package brain.api;

import java.util.*;
import jakarta.validation.constraints.*;

public record NoteWrite(
    @NotNull Long baseVersion,
    @NotNull @Size(min=1, max=50000) String text,
    String title,
    @NotNull List<String> tags,
    String category,
    @NotNull Boolean favorite,
    @NotNull Boolean archived,
    @NotNull Boolean privateNote,
    @NotNull List<Todo> tasks
) {}
