package com.ilyalivingstone.aiadvent.day17.crm;

/** Клиент/тикет не найден в mock CRM API. */
public class CrmNotFoundException extends RuntimeException {

    private final String customerId;

    public CrmNotFoundException(String customerId) {
        super("Клиент " + customerId + " не найден в mock CRM API");
        this.customerId = customerId;
    }

    public String customerId() {
        return customerId;
    }
}
