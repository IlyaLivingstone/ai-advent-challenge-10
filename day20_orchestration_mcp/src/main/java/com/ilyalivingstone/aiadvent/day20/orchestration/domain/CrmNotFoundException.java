package com.ilyalivingstone.aiadvent.day20.orchestration.domain;

/** Клиент не найден в mock CRM. */
public class CrmNotFoundException extends RuntimeException {

    private final String customerId;

    public CrmNotFoundException(String customerId) {
        super("Клиент не найден: " + customerId);
        this.customerId = customerId;
    }

    public String customerId() {
        return customerId;
    }
}
