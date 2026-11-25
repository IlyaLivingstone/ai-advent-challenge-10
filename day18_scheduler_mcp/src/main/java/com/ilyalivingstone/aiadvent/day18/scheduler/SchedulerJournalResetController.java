package com.ilyalivingstone.aiadvent.day18.scheduler;

import java.util.LinkedHashMap;
import java.util.Map;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.server.ResponseStatusException;

/** Явная очистка журналов запусков, отчётов и live-ленты без удаления задач. */
@RestController
@RequestMapping("/api/scheduler/journals")
public class SchedulerJournalResetController {

    private final SchedulerService scheduler;
    private final RunStore runStore;
    private final SummaryStore summaryStore;
    private final SchedulerChatJournal chatJournal;
    private final SchedulerOwnershipStore ownership;

    public SchedulerJournalResetController(SchedulerService scheduler, RunStore runStore,
                                           SummaryStore summaryStore, SchedulerChatJournal chatJournal,
                                           SchedulerOwnershipStore ownership) {
        this.scheduler = scheduler;
        this.runStore = runStore;
        this.summaryStore = summaryStore;
        this.chatJournal = chatJournal;
        this.ownership = ownership;
    }

    @DeleteMapping
    public Map<String, Object> clear(@RequestParam(required = false) String sessionId) {
        Map<String, Object> status = scheduler.status();
        Object running = status.get("runningTasks");
        if (running instanceof Number number && number.longValue() > 0) {
            throw new ResponseStatusException(HttpStatus.CONFLICT,
                    "Нельзя очищать журналы, пока выполняется фоновая задача");
        }
        boolean scoped = sessionId != null && !sessionId.isBlank();
        java.util.Set<String> taskIds = scoped
                ? new java.util.LinkedHashSet<>(ownership.taskIds(sessionId))
                : java.util.Set.of();
        int runs = scoped ? runStore.deleteByTaskIds(taskIds) : runStore.clearAll();
        int reports = scoped ? summaryStore.deleteByTaskIds(taskIds) : summaryStore.clearAll();
        SchedulerChatEvent reset = scoped
                ? chatJournal.deleteScopedAndReset(taskIds, "")
                : chatJournal.clear("");
        Map<String, Object> result = new LinkedHashMap<>();
        result.put("status", "cleared");
        result.put("sessionId", scoped ? sessionId : "");
        result.put("runs", runs);
        result.put("reports", reports);
        result.put("tasksPreserved", scheduler.tasks().size());
        result.put("latestChatEventId", reset.id());
        return result;
    }
}
