// Generated from contract/openapi.json. Do not edit.
package brain.api;

import java.util.*;
import jakarta.validation.constraints.*;

public record SynapseRagEvent(
    @NotNull SynapseRagType type,
    @NotNull SynapseRagStage stage,
    @NotNull List<ChunkRef> chunks
) {}
