// Generated from contract/openapi.json. Do not edit.
package brain.api;

import java.util.*;
import jakarta.validation.constraints.*;

public record Filters(
    List<String> tags,
    String category,
    Boolean favorite,
    Boolean archived,
    java.time.Instant from,
    java.time.Instant to
) {}
