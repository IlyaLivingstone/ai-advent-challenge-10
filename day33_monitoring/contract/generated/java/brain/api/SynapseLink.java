// Generated from contract/openapi.json. Do not edit.
package brain.api;

import java.util.*;
import jakarta.validation.constraints.*;

public record SynapseLink(
    @NotNull String source,
    @NotNull String target,
    @NotNull SynapseLinkKind kind,
    Double weight
) {}
