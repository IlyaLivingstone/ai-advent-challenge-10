package com.ilyalivingstone.aiadvent.day18.scheduler;

import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import org.springframework.stereotype.Component;

/** Каскадное удаление scheduler-данных при удалении сессии. */
@Component
public class SchedulerSessionCleanup {

    private final SchedulerService scheduler;
    private final SchedulerOwnershipStore ownership;
    private final RunStore runs;
    private final SummaryStore summaries;
    private final SchedulerChatJournal chat;

    public SchedulerSessionCleanup(SchedulerService scheduler, SchedulerOwnershipStore ownership,
                                   RunStore runs, SummaryStore summaries, SchedulerChatJournal chat) {
        this.scheduler = scheduler;
        this.ownership = ownership;
        this.runs = runs;
        this.summaries = summaries;
        this.chat = chat;
    }

    public Map<String, Object> deleteForSession(String sessionId) {
        List<String> taskIds = ownership.taskIds(sessionId);
        Set<String> ids = new LinkedHashSet<>(taskIds);
        int tasks = 0;
        for (String taskId : taskIds) {
            try {
                scheduler.delete(taskId);
                tasks++;
            } catch (SchedulerNotFoundException ignored) {
                // Данные задачи могли уже быть удалены отдельно.
            }
        }
        int runCount = runs.deleteByTaskIds(ids);
        int reportCount = summaries.deleteByTaskIds(ids);
        int chatCount = chat.deleteByTaskIds(ids);
        ownership.removeSession(sessionId);
        Map<String, Object> result = new LinkedHashMap<>();
        result.put("sessionId", sessionId);
        result.put("tasks", tasks);
        result.put("runs", runCount);
        result.put("reports", reportCount);
        result.put("chatEvents", chatCount);
        return result;
    }
}
