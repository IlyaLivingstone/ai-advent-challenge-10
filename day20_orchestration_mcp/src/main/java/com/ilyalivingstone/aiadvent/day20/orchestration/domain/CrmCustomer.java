package com.ilyalivingstone.aiadvent.day20.orchestration.domain;

/** Клиент mock CRM. {@code openTickets} вычисляется из фактических тикетов. */
public record CrmCustomer(String id, String name, String contact, String email,
                          String plan, String status, String since, int openTickets) {

    public CrmCustomer withOpenTickets(int count) {
        return new CrmCustomer(id, name, contact, email, plan, status, since, count);
    }
}
