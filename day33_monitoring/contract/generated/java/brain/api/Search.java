// Generated from contract/openapi.json. Do not edit.
package brain.api;

import java.util.*;
import jakarta.validation.constraints.*;

public record Search(
    @NotNull @Size(min=1, max=1000) String query,
    Filters filters,
    Integer limit
) {}
