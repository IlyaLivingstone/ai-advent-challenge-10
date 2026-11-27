package com.ilyalivingstone.aiadvent.day20;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;

public class AgentSession {

    private final String id;
    private final List<Map<String, Object>> messages = new ArrayList<>();
    private TokenStats tokenStats;
    private String summary = "";
    private int summarizedCount;
    private boolean compressionEnabled = true;
    private ContextStrategy strategy = ContextStrategy.SUMMARY;
    private final java.util.Map<String, String> facts = new java.util.LinkedHashMap<>();
    private final java.util.Map<String, String> working = new java.util.LinkedHashMap<>();
    private String profileId = "brief";
    private boolean profileEnabled = true;
    private boolean shortTermEnabled = true;
    private boolean workingEnabled = true;
    private boolean longTermEnabled = true;
    private boolean taskToolsEnabled = false;
    private TaskState taskState = TaskState.initial();
    private final List<TaskStateEvent> taskHistory = new ArrayList<>();

    public AgentSession(String id) {
        this.id = id;
        this.tokenStats = TokenStats.empty(0);
    }

    public AgentSession(String id, List<Map<String, Object>> history, int contextLimit) {
        this.id = id;
        this.messages.addAll(history);
        this.tokenStats = TokenStats.empty(contextLimit);
    }

    public AgentSession(String id, SessionSnapshot snapshot, int contextLimit) {
        this.id = id;
        if (snapshot != null) {
            this.messages.addAll(snapshot.messages() == null ? List.of() : snapshot.messages());
            this.summary = snapshot.summary() == null ? "" : snapshot.summary();
            this.summarizedCount = snapshot.summarizedCount();
            this.compressionEnabled = snapshot.compressionEnabled();
            this.strategy = snapshot.strategy() == null ? ContextStrategy.SUMMARY : snapshot.strategy();
            if (snapshot.facts() != null) this.facts.putAll(snapshot.facts());
            if (snapshot.working() != null) {
                this.working.putAll(snapshot.working());
                normalizeWorkingKeys();
            }
            this.profileId = snapshot.profileId() == null ? "brief" : snapshot.profileId();
            this.profileEnabled = snapshot.profileEnabled() == null || snapshot.profileEnabled();
            this.shortTermEnabled = snapshot.shortTermEnabled() == null || snapshot.shortTermEnabled();
            this.workingEnabled = snapshot.workingEnabled() == null || snapshot.workingEnabled();
            this.longTermEnabled = snapshot.longTermEnabled() == null || snapshot.longTermEnabled();
            this.taskToolsEnabled = Boolean.TRUE.equals(snapshot.taskToolsEnabled());
            this.taskState = snapshot.taskState() == null ? TaskState.initial() : snapshot.taskState();
            if (snapshot.taskHistory() != null) this.taskHistory.addAll(snapshot.taskHistory());
            this.tokenStats = snapshot.tokenStats() == null ? TokenStats.empty(contextLimit) : snapshot.tokenStats();
        } else {
            this.tokenStats = TokenStats.empty(contextLimit);
        }
    }

    public AgentSession(String id, List<Map<String, Object>> history) {
        this.id = id;
        this.messages.addAll(history);
    }

    public String id() {
        return id;
    }

    public synchronized List<Map<String, Object>> messages() {
        return messages;
    }

    public synchronized void reset() {
        messages.clear();
        summary = "";
        summarizedCount = 0;
        compressionEnabled = true;
        strategy = ContextStrategy.SUMMARY;
        facts.clear();
        working.clear();
        profileId = "brief";
        profileEnabled = true;
        shortTermEnabled = true;
        workingEnabled = true;
        longTermEnabled = true;
        taskState = TaskState.initial();
        taskHistory.clear();
        tokenStats = TokenStats.empty(tokenStats.contextLimit());
    }

    public synchronized String summary() { return summary; }
    public synchronized int summarizedCount() { return summarizedCount; }
    public synchronized boolean compressionEnabled() { return compressionEnabled; }
    public synchronized ContextStrategy strategy() { return strategy; }
    public synchronized void strategy(ContextStrategy strategy) { this.strategy = strategy; }
    public synchronized java.util.Map<String, String> facts() { return facts; }
    /** Рабочая память не должна хранить один смысловой ключ в разном регистре. */
    private void normalizeWorkingKeys() {
        java.util.Map<String, String> normalized = new java.util.LinkedHashMap<>();
        working.forEach((key, value) -> {
            String existing = normalized.keySet().stream()
                    .filter(candidate -> candidate.equalsIgnoreCase(key))
                    .findFirst().orElse(null);
            if (existing != null) {
                normalized.remove(existing);
            }
            normalized.put(key, value);
        });
        working.clear();
        working.putAll(normalized);
    }

    public synchronized java.util.Map<String, String> working() { return working; }
    public synchronized String profileId() { return profileId; }
    public synchronized void profileId(String profileId) { this.profileId = profileId == null ? "" : profileId; }
    public synchronized boolean profileEnabled() { return profileEnabled; }
    public synchronized void profileEnabled(boolean enabled) { this.profileEnabled = enabled; }
    public synchronized boolean shortTermEnabled() { return shortTermEnabled; }
    public synchronized boolean workingEnabled() { return workingEnabled; }
    public synchronized boolean longTermEnabled() { return longTermEnabled; }
    public synchronized void enabled(MemoryLayer layer, boolean enabled) {
        switch (layer) {
            case SHORT_TERM -> shortTermEnabled = enabled;
            case WORKING -> workingEnabled = enabled;
            case LONG_TERM -> longTermEnabled = enabled;
        }
    }
    public synchronized void compressionEnabled(boolean enabled) { this.compressionEnabled = enabled; }
    public synchronized void summary(String summary, int summarizedCount) {
        this.summary = summary == null ? "" : summary;
        this.summarizedCount = summarizedCount;
    }

    public synchronized boolean taskToolsEnabled() { return taskToolsEnabled; }
    public synchronized void taskToolsEnabled(boolean value) { this.taskToolsEnabled = value; }
    public synchronized TaskState taskState() { return taskState; }
    public synchronized void taskState(TaskState taskState) {
        this.taskState = taskState == null ? TaskState.initial() : taskState;
    }
    public synchronized List<TaskStateEvent> taskHistory() { return taskHistory; }

    public synchronized TokenStats tokenStats() {
        return tokenStats;
    }

    public synchronized void tokenStats(TokenStats tokenStats) {
        this.tokenStats = tokenStats;
    }
}
