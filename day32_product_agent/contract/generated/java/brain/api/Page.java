// Generated from contract/openapi.json. Do not edit.
package brain.api;

import java.util.*;
import jakarta.validation.constraints.*;

public record Page(
    @NotNull List<Change> changes,
    @NotNull Long cursor,
    @NotNull Boolean hasMore
) {}
