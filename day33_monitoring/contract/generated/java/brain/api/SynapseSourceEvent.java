// Generated from contract/openapi.json. Do not edit.
package brain.api;

import java.util.*;
import jakarta.validation.constraints.*;

public record SynapseSourceEvent(
    @NotNull SynapseSourceType type,
    @NotNull Citation citation,
    @NotNull ChunkRef chunk
) {}
