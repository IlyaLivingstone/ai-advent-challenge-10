package com.ilyalivingstone.aiadvent.day20;

import java.util.Map;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/** Явная очистка всех append-only журналов Day 15 без изменения фактов и инвариантов. */
@RestController
@RequestMapping("/api/agent/journals")
public class JournalController {

    private final AgentService agentService;

    public JournalController(AgentService agentService) {
        this.agentService = agentService;
    }

    @DeleteMapping
    public Map<String, Object> clear() {
        return agentService.clearAllJournals();
    }
}
