package com.ilyalivingstone.aiadvent.day20.orchestration.domain;

/** Проект не найден в детерминированном каталоге projects-MCP. */
public class ProjectNotFoundException extends RuntimeException {

    private final String projectId;

    public ProjectNotFoundException(String projectId) {
        super("Проект не найден: " + projectId);
        this.projectId = projectId;
    }

    public String projectId() {
        return projectId;
    }
}
