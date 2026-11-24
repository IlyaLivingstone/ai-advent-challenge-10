package com.ilyalivingstone.aiadvent.day17.crm;

import org.springframework.boot.context.properties.ConfigurationProperties;

/** Адрес mock CRM API. Пусто — тот же процесс, фактический локальный порт. */
@ConfigurationProperties(prefix = "app.crm")
public class CrmProperties {

    private String baseUrl = "";

    public String getBaseUrl() {
        return baseUrl;
    }

    public void setBaseUrl(String baseUrl) {
        this.baseUrl = baseUrl;
    }
}
