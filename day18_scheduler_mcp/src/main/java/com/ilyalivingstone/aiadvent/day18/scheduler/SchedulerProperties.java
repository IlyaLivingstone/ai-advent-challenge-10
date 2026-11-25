package com.ilyalivingstone.aiadvent.day18.scheduler;

import org.springframework.boot.context.properties.ConfigurationProperties;

/** Настройки фонового планировщика Day 18. */
@ConfigurationProperties(prefix = "app.scheduler")
public class SchedulerProperties {

    /** false — не запускать расписания (API и ручной run-now остаются доступны). */
    private boolean enabled = true;

    /** Каталог tasks.json, runs/ и summaries/. */
    private String dir = "data/scheduler";

    /** Размер пула фоновых запусков; одна задача всё равно не запускается параллельно сама с собой. */
    private int poolSize = 4;

    /** Сколько ждать текущий запуск при graceful shutdown. */
    private int shutdownTimeoutSeconds = 15;

    /** Лимит раундов tool-loop на один запуск. */
    private int maxToolRounds = 6;

    /** Сколько запусков максимум читать для одного LLM-отчёта. */
    private int reportRunLimit = 5000;

    public boolean isEnabled() {
        return enabled;
    }

    public void setEnabled(boolean enabled) {
        this.enabled = enabled;
    }

    public String getDir() {
        return dir;
    }

    public void setDir(String dir) {
        this.dir = dir;
    }

    public int getPoolSize() {
        return poolSize;
    }

    public void setPoolSize(int poolSize) {
        this.poolSize = poolSize;
    }

    public int getShutdownTimeoutSeconds() {
        return shutdownTimeoutSeconds;
    }

    public void setShutdownTimeoutSeconds(int shutdownTimeoutSeconds) {
        this.shutdownTimeoutSeconds = shutdownTimeoutSeconds;
    }

    public int getMaxToolRounds() {
        return maxToolRounds;
    }

    public void setMaxToolRounds(int maxToolRounds) {
        this.maxToolRounds = maxToolRounds;
    }

    public int getReportRunLimit() {
        return reportRunLimit;
    }

    public void setReportRunLimit(int reportRunLimit) {
        this.reportRunLimit = reportRunLimit;
    }
}
