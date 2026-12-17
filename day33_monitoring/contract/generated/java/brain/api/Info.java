// Generated from contract/openapi.json. Do not edit.
package brain.api;

import java.util.*;
import jakarta.validation.constraints.*;

public record Info(
    @NotNull String status,
    @NotNull String version
) {}
