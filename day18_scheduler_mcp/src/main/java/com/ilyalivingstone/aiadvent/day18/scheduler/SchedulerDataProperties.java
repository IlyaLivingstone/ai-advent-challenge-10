package com.ilyalivingstone.aiadvent.day18.scheduler;

import java.util.Map;

/** Базовый URL mock API данных планировщика. Пусто — этот же процесс и порт 8096. */
@org.springframework.boot.context.properties.ConfigurationProperties(prefix = "app.scheduler-data")
public class SchedulerDataProperties {

    private String baseUrl = "";

    public String getBaseUrl() {
        return baseUrl;
    }

    public void setBaseUrl(String baseUrl) {
        this.baseUrl = baseUrl;
    }
}
