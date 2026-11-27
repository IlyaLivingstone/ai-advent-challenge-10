package com.ilyalivingstone.aiadvent.day20.orchestration.api;

import com.ilyalivingstone.aiadvent.day20.orchestration.OrchestrationManager;
import com.ilyalivingstone.aiadvent.day20.orchestration.scenario.DiagnosticScenarioService;
import com.ilyalivingstone.aiadvent.day20.orchestration.scenario.ScenarioConflictException;
import com.ilyalivingstone.aiadvent.day20.orchestration.scenario.ScenarioResult;
import java.util.Map;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.server.ResponseStatusException;

/** REST панели оркестрации трёх MCP-серверов. */
@RestController
@RequestMapping("/api/orchestration")
public class OrchestrationController {

    private final OrchestrationManager manager;
    private final DiagnosticScenarioService scenario;

    public OrchestrationController(OrchestrationManager manager,
                                   DiagnosticScenarioService scenario) {
        this.manager = manager;
        this.scenario = scenario;
    }

    @GetMapping("/status")
    public Map<String, Object> status() {
        return manager.status();
    }

    @GetMapping("/tools")
    public Map<String, Object> tools() {
        return manager.toolsView();
    }

    @PostMapping("/connections/{server}/reconnect")
    public Map<String, Object> reconnect(@PathVariable String server) {
        requireServer(server);
        return manager.reconnect(server);
    }

    @PostMapping("/connections/{server}/shutdown")
    public Map<String, Object> shutdown(@PathVariable String server) {
        requireServer(server);
        return manager.shutdown(server);
    }

    @PostMapping("/connections/{server}/simulate-failure")
    public Map<String, Object> simulateFailure(@PathVariable String server) {
        requireServer(server);
        return manager.simulateFailure(server);
    }

    @PostMapping("/scenario")
    public ScenarioResult scenario(@RequestBody(required = false) Map<String, Object> body) {
        String mode = body == null || body.get("mode") == null
                ? "normal" : String.valueOf(body.get("mode"));
        try {
            return scenario.run(mode);
        } catch (ScenarioConflictException error) {
            throw new ResponseStatusException(HttpStatus.CONFLICT, error.getMessage(), error);
        } catch (IllegalArgumentException error) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, error.getMessage(), error);
        }
    }

    private void requireServer(String server) {
        if (!manager.hasServer(server)) {
            throw new ResponseStatusException(HttpStatus.NOT_FOUND,
                    "Неизвестный MCP-сервер: " + server);
        }
    }
}
