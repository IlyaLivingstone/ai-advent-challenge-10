package com.ilyalivingstone.aiadvent.day17.crm;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

/** Детерминированный mock CRM API: данные, фильтры, ошибки и создание тикета. */
class CrmServiceTest {

    private CrmService crm;

    @BeforeEach
    void setUp() {
        crm = new CrmService();
    }

    @Test
    void exposesDeterministicCustomers() {
        List<CrmCustomer> customers = crm.customers(null);

        assertThat(customers).extracting(CrmCustomer::id)
                .containsExactly("C-1001", "C-1002", "C-1003", "C-1004", "C-1005");
        assertThat(customers.getFirst().company()).isEqualTo("ООО «Ромашка»");
        assertThat(customers.getFirst().openTickets()).isEqualTo(1);
        assertThat(customers.getFirst().tags()).containsExactly("vip", "support");
    }

    @Test
    void filtersByStatusAndRejectsUnknownStatus() {
        assertThat(crm.customers("active")).extracting(CrmCustomer::id)
                .containsExactly("C-1001", "C-1003");
        assertThat(crm.customers("trial")).singleElement()
                .satisfies(customer -> assertThat(customer.id()).isEqualTo("C-1002"));
        assertThatThrownBy(() -> crm.customers("deleted"))
                .isInstanceOf(CrmValidationException.class)
                .hasMessageContaining("Неизвестный status");
    }

    @Test
    void unknownCustomerAndEmptyIdAreRejected() {
        assertThatThrownBy(() -> crm.customer("C-9999"))
                .isInstanceOf(CrmNotFoundException.class)
                .hasMessageContaining("C-9999");
        assertThatThrownBy(() -> crm.customer("  "))
                .isInstanceOf(CrmValidationException.class)
                .hasMessageContaining("customerId");
    }

    @Test
    void returnsTicketsOfCustomerInStableOrder() {
        assertThat(crm.tickets("C-1001")).extracting(CrmTicket::id)
                .containsExactly("T-2001", "T-2002");
        assertThat(crm.tickets("C-1001").getFirst().priority()).isEqualTo("high");
        assertThatThrownBy(() -> crm.tickets("C-9999"))
                .isInstanceOf(CrmNotFoundException.class);
    }

    @Test
    void createsTicketDeterministically() {
        CrmTicket ticket = crm.createTicket("C-1002", "Проверка создания тикета", null);

        assertThat(ticket.id()).isEqualTo("T-2007");
        assertThat(ticket.status()).isEqualTo("open");
        assertThat(ticket.priority()).isEqualTo("normal");
        assertThat(ticket.createdAt()).isEqualTo("2026-11-24T12:00:00Z");
        assertThat(crm.tickets("C-1002")).extracting(CrmTicket::id)
                .containsExactly("T-2006", "T-2007");
        assertThat(crm.customer("C-1002").openTickets()).isEqualTo(2);
    }

    @Test
    void validatesTicketFields() {
        assertThatThrownBy(() -> crm.createTicket("C-1002", "Нормальная тема", "urgent"))
                .isInstanceOf(CrmValidationException.class)
                .hasMessageContaining("priority");
        assertThatThrownBy(() -> crm.createTicket("C-1002", " ab ", "low"))
                .isInstanceOf(CrmValidationException.class)
                .hasMessageContaining("subject");
        assertThatThrownBy(() -> crm.createTicket("C-9999", "Тема тикета", "low"))
                .isInstanceOf(CrmNotFoundException.class);
    }

    @Test
    void summaryCountsCustomersAndTicketsByStatus() {
        Map<String, Object> summary = crm.summary();

        assertThat(summary).containsEntry("customers", 5).containsEntry("tickets", 6);
        assertThat(summary.get("customersByStatus")).asInstanceOf(
                        org.assertj.core.api.InstanceOfAssertFactories.map(String.class, Integer.class))
                .containsEntry("active", 2)
                .containsEntry("trial", 1)
                .containsEntry("paused", 1)
                .containsEntry("churned", 1);
        assertThat(summary.get("ticketsByStatus")).asInstanceOf(
                        org.assertj.core.api.InstanceOfAssertFactories.map(String.class, Integer.class))
                .containsEntry("open", 3)
                .containsEntry("pending", 1)
                .containsEntry("closed", 2);
    }
}
