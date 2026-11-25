package com.ilyalivingstone.aiadvent.day18.scheduler;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/** Live-лента фоновых событий для основного чата. */
@RestController
@RequestMapping("/api/scheduler/chat")
public class SchedulerChatController {

    private final SchedulerChatJournal journal;
    private final SchedulerOwnershipStore ownership;

    public SchedulerChatController(SchedulerChatJournal journal, SchedulerOwnershipStore ownership) {
        this.journal = journal;
        this.ownership = ownership;
    }

    @GetMapping
    public Map<String, Object> events(@RequestParam(defaultValue = "0") long after,
                                      @RequestParam(defaultValue = "200") int limit,
                                      @RequestParam(required = false) String sessionId) {
        java.util.Set<String> allowed = sessionId == null || sessionId.isBlank()
                ? null : new java.util.LinkedHashSet<>(ownership.taskIds(sessionId));
        List<SchedulerChatEvent> events = journal.after(after, limit, allowed);
        Map<String, Object> result = new LinkedHashMap<>();
        result.put("events", events);
        result.put("count", events.size());
        result.put("latestId", journal.latestId());
        return result;
    }
}
