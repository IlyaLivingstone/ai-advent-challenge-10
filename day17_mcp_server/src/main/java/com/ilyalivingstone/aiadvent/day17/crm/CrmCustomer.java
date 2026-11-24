package com.ilyalivingstone.aiadvent.day17.crm;

import java.util.List;

/** Клиент мини-CRM. Данные детерминированы и создаются при старте приложения. */
public record CrmCustomer(String id, String name, String company, String email,
                          String status, String plan, String since,
                          List<String> tags, int openTickets) {

    public CrmCustomer withOpenTickets(int count) {
        return new CrmCustomer(id, name, company, email, status, plan, since, tags, count);
    }
}
