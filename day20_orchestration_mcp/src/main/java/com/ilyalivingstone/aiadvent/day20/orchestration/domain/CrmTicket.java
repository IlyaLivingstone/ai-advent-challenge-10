package com.ilyalivingstone.aiadvent.day20.orchestration.domain;

/** Тикет mock CRM. */
public record CrmTicket(String id, String customerId, String subject, String status,
                        String priority, String createdAt) {
}
