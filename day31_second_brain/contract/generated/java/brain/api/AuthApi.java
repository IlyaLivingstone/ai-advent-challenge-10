// Generated from contract/openapi.json. Do not edit.
package brain.api;

import java.util.*;
import jakarta.validation.constraints.*;

import org.springframework.web.bind.annotation.*;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;

public interface AuthApi {
    @PostMapping(path="/api/v1/auth/register", produces="application/json")
    Session register(@RequestHeader("X-Client") String xClient, @jakarta.validation.Valid @RequestBody Register body);

    @PostMapping(path="/api/v1/auth/login", produces="application/json")
    Session login(@RequestHeader("X-Client") String xClient, @jakarta.validation.Valid @RequestBody Login body);

    @PostMapping(path="/api/v1/auth/refresh", produces="application/json")
    Session refresh(@RequestHeader("X-Client") String xClient, @jakarta.validation.Valid @RequestBody Refresh body);

    @PostMapping(path="/api/v1/auth/logout", produces="application/json")
    Info logout(@RequestHeader("X-Client") String xClient, @jakarta.validation.Valid @RequestBody Refresh body);
}
