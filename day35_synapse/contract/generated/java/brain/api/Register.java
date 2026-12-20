// Generated from contract/openapi.json. Do not edit.
package brain.api;

import java.util.*;
import jakarta.validation.constraints.*;

public record Register(
    @NotNull String email,
    @NotNull String password,
    @NotNull String invite
) {}
