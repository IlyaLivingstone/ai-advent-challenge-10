package com.ilyalivingstone.aiadvent.day20.orchestration.domain;

import java.util.List;

/**
 * Проект детерминированного каталога projects-MCP.
 *
 * <p>{@code customerId} связывает проект с клиентом mock CRM, поэтому длинный
 * сценарий может перейти от projects к crm без выдумывания идентификаторов.</p>
 */
public record Project(String id, String name, String customerId, String status,
                      List<String> tags, String summary, String updatedAt) {

    public Project {
        tags = tags == null ? List.of() : List.copyOf(tags);
    }
}
