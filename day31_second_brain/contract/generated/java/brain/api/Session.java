// Generated from contract/openapi.json. Do not edit.
package brain.api;

import java.util.*;
import jakarta.validation.constraints.*;

public record Session(
    @NotNull UUID userId,
    @NotNull String email,
    @NotNull String accessToken,
    String refreshToken
) {}
