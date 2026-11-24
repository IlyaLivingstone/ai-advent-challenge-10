package com.ilyalivingstone.aiadvent.day17.crm;

import java.util.List;
import java.util.Map;

/** Клиент REST mock API. Реализация ходит по HTTP, а не в {@link CrmService}. */
public interface CrmApiClient {

    List<CrmCustomer> listCustomers(String status);

    CrmCustomer getCustomer(String customerId);

    List<CrmTicket> getTickets(String customerId);

    CrmTicket createTicket(String customerId, String subject, String priority);

    Map<String, Object> summary();

    /** Базовый URL, по которому реально вызывается mock API. */
    String baseUrl();
}
