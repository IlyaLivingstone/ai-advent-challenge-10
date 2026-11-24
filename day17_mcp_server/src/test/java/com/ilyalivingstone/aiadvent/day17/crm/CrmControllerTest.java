package com.ilyalivingstone.aiadvent.day17.crm;

import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;

/** REST mock API: детерминированные данные, фильтры, 404 и создание тикета. */
@SpringBootTest(properties = {
        "app.agent.storage-dir=target/test-day17-crm-controller-sessions",
        "app.memory.dir=target/test-day17-crm-controller-memory",
        "app.invariants.dir=target/test-day17-crm-controller-invariants",
        "app.profile.dir=target/test-day17-crm-controller-profiles",
        "app.model-log.file=target/test-day17-crm-controller-model-requests.jsonl",
        "app.mcp.auto-connect=false"
})
@AutoConfigureMockMvc
class CrmControllerTest {

    @Autowired
    private MockMvc mockMvc;

    @Test
    void listsCustomersAndFiltersByStatus() throws Exception {
        mockMvc.perform(get("/api/crm/customers"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.length()").value(5))
                .andExpect(jsonPath("$[0].id").value("C-1001"))
                .andExpect(jsonPath("$[0].company").value("ООО «Ромашка»"))
                .andExpect(jsonPath("$[0].openTickets").value(1));
        mockMvc.perform(get("/api/crm/customers").param("status", "active"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.length()").value(2))
                .andExpect(jsonPath("$[1].id").value("C-1003"));
    }

    @Test
    void returnsCustomerAndTickets() throws Exception {
        mockMvc.perform(get("/api/crm/customers/C-1001/tickets"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.length()").value(2))
                .andExpect(jsonPath("$[0].id").value("T-2001"))
                .andExpect(jsonPath("$[0].subject").value("Не приходит отчёт по API"));
    }

    @Test
    void unknownCustomerIs404WithCode() throws Exception {
        mockMvc.perform(get("/api/crm/customers/C-9999"))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.code").value("CUSTOMER_NOT_FOUND"))
                .andExpect(jsonPath("$.error").value(org.hamcrest.Matchers.containsString("C-9999")));
    }

    @Test
    void invalidStatusIs400() throws Exception {
        mockMvc.perform(get("/api/crm/customers").param("status", "deleted"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("INVALID_ARGUMENT"));
    }

    @Test
    void createsTicketOverRest() throws Exception {
        mockMvc.perform(post("/api/crm/tickets")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"customerId":"C-1003","subject":"REST-проверка тикета","priority":"high"}
                                """))
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.id").value("T-2007"))
                .andExpect(jsonPath("$.customerId").value("C-1003"))
                .andExpect(jsonPath("$.priority").value("high"))
                .andExpect(jsonPath("$.createdAt").value("2026-11-24T12:00:00Z"));
    }

    @Test
    void summaryIsExposed() throws Exception {
        mockMvc.perform(get("/api/crm/summary"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.customers").value(5))
                .andExpect(jsonPath("$.tickets").value(6));
    }
}
