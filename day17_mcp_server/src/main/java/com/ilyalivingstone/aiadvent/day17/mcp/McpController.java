package com.ilyalivingstone.aiadvent.day17.mcp;

import java.util.LinkedHashMap;
import java.util.Map;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/**
 * Статус MCP-подключения, список tools/list, ручной reconnect/shutdown и
 * прямой вызов MCP-инструмента для диагностики/демо.
 */
@RestController
@RequestMapping("/api/mcp")
public class McpController {

    private final McpClientService mcp;

    public McpController(McpClientService mcp) {
        this.mcp = mcp;
    }

    @GetMapping("/status")
    public Map<String, Object> status() {
        return mcp.status();
    }

    @GetMapping("/tools")
    public Map<String, Object> tools() {
        Map<String, Object> status = mcp.status();
        Map<String, Object> view = new LinkedHashMap<>();
        view.put("state", status.get("state"));
        view.put("serverName", status.get("serverName"));
        view.put("transport", status.get("transport"));
        view.put("tools", status.get("tools"));
        view.put("rejectedTools", status.get("rejectedTools"));
        return view;
    }

    @PostMapping("/reconnect")
    public Map<String, Object> reconnect() {
        return mcp.reconnect();
    }

    @PostMapping("/shutdown")
    public Map<String, Object> shutdown() {
        return mcp.shutdown();
    }

    @PostMapping("/call")
    public ResponseEntity<Map<String, Object>> call(@RequestBody CallRequest request) {
        if (request == null || request.tool() == null || request.tool().isBlank()) {
            return ResponseEntity.badRequest().body(Map.of("ok", false, "error", "Поле tool обязательно"));
        }
        try {
            Map<String, Object> result = mcp.call(request.tool(),
                    request.arguments() == null ? Map.of() : request.arguments());
            return ResponseEntity.ok(result);
        } catch (RuntimeException error) {
            Map<String, Object> body = new LinkedHashMap<>();
            body.put("ok", false);
            body.put("isError", true);
            body.put("error", String.valueOf(error.getMessage()));
            body.put("tool", request.tool());
            return ResponseEntity.ok(body);
        }
    }

    public record CallRequest(String tool, Map<String, Object> arguments) {
    }
}
