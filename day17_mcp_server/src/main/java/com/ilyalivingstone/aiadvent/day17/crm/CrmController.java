package com.ilyalivingstone.aiadvent.day17.crm;

import java.util.List;
import java.util.Map;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

/**
 * REST mock API мини-CRM. Это самостоятельный HTTP API; MCP-инструменты
 * вызывают его по HTTP, а не обращаются к {@link CrmService} напрямую.
 */
@RestController
@RequestMapping("/api/crm")
public class CrmController {

    private final CrmService crm;

    public CrmController(CrmService crm) {
        this.crm = crm;
    }

    @GetMapping("/summary")
    public Map<String, Object> summary() {
        return crm.summary();
    }

    @GetMapping("/customers")
    public List<CrmCustomer> customers(@RequestParam(required = false) String status) {
        return crm.customers(status);
    }

    @GetMapping("/customers/{id}")
    public CrmCustomer customer(@PathVariable String id) {
        return crm.customer(id);
    }

    @GetMapping("/customers/{id}/tickets")
    public List<CrmTicket> tickets(@PathVariable String id) {
        return crm.tickets(id);
    }

    @PostMapping("/tickets")
    @ResponseStatus(HttpStatus.CREATED)
    public CrmTicket createTicket(@RequestBody CreateTicketRequest request) {
        if (request == null) {
            throw new CrmValidationException("Тело запроса обязательно");
        }
        return crm.createTicket(request.customerId(), request.subject(), request.priority());
    }

    public record CreateTicketRequest(String customerId, String subject, String priority) {
    }
}
