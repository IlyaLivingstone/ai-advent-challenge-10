// Generated from contract/openapi.json. Do not edit.
package brain.api;

import java.util.*;
import jakarta.validation.constraints.*;

public record SynapseMap(
    @NotNull List<SynapseNote> notes,
    @NotNull List<ChunkRef> chunks,
    @NotNull List<SynapseLink> links,
    @NotNull Boolean truncated
) {}
