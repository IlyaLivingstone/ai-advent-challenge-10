package com.ilyalivingstone.aiadvent.day17.crm;

/** Тикет мини-CRM. */
public record CrmTicket(String id, String customerId, String subject, String status,
                        String priority, String createdAt, String assignee) {
}
