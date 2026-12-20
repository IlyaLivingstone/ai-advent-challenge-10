// Generated from contract/openapi.json. Do not edit.
package brain.api;

import java.util.*;
import jakarta.validation.constraints.*;

import org.springframework.web.bind.annotation.*;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;

public interface SynapseApi {
    @GetMapping(path="/api/v1/synapse/map", produces="application/json")
    SynapseMap synapseMap();
}
