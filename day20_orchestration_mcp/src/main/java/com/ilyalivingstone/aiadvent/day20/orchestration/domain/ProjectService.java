package com.ilyalivingstone.aiadvent.day20.orchestration.domain;

import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import org.springframework.stereotype.Service;

/**
 * Детерминированный in-memory каталог проектов (данные projects-MCP).
 *
 * <p>Набор фиксирован и упорядочен по {@code id}; поиск регистронезависимый по
 * name/summary/tags. {@code search("CRM")} всегда возвращает {@code P-1001}.</p>
 */
@Service
public class ProjectService {

    public static final int MIN_LIMIT = 1;
    public static final int MAX_LIMIT = 20;
    public static final int DEFAULT_LIMIT = 5;

    private final List<Project> projects = List.of(
            new Project("P-1001", "Атлас CRM", "C-2001", "active", List.of("crm", "b2b"),
                    "Внедрение CRM для отдела продаж", "2026-11-18T10:00:00Z"),
            new Project("P-1002", "Пульс Аналитика", "C-2002", "active", List.of("analytics"),
                    "BI-дашборды по выручке", "2026-11-19T11:30:00Z"),
            new Project("P-1003", "Миграция ERP", "C-2003", "paused", List.of("erp", "migration"),
                    "Перенос учётного контура", "2026-11-15T09:15:00Z"),
            new Project("P-1004", "Поддержка 24/7", "C-2004", "active", List.of("support"),
                    "Круглосуточная поддержка клиентов", "2026-11-20T14:45:00Z"),
            new Project("P-1005", "Онбординг партнёров", "C-2005", "trial", List.of("partners"),
                    "Программа подключения партнёров", "2026-11-21T08:00:00Z")
    );

    /** Поиск проектов по name/summary/tags; пустой результат — не ошибка. */
    public List<Project> search(String query, Integer limit) {
        String needle = normalizeQuery(query);
        int effectiveLimit = normalizeLimit(limit);
        String lower = needle.toLowerCase(Locale.ROOT);
        List<Project> matches = new ArrayList<>();
        for (Project project : projects) {
            if (matches(project, lower)) {
                matches.add(project);
                if (matches.size() >= effectiveLimit) {
                    break;
                }
            }
        }
        return List.copyOf(matches);
    }

    public Project get(String projectId) {
        String id = projectId == null ? "" : projectId.strip();
        if (id.isEmpty()) {
            throw new IllegalArgumentException("Поле projectId обязательно и не может быть пустым");
        }
        for (Project project : projects) {
            if (project.id().equals(id)) {
                return project;
            }
        }
        throw new ProjectNotFoundException(id);
    }

    public List<Project> all() {
        return projects;
    }

    public int count() {
        return projects.size();
    }

    private static boolean matches(Project project, String lowerQuery) {
        if (project.name().toLowerCase(Locale.ROOT).contains(lowerQuery)
                || project.summary().toLowerCase(Locale.ROOT).contains(lowerQuery)) {
            return true;
        }
        return project.tags().stream()
                .anyMatch(tag -> tag.toLowerCase(Locale.ROOT).contains(lowerQuery));
    }

    private static String normalizeQuery(String query) {
        String value = query == null ? "" : query.strip();
        if (value.isEmpty()) {
            throw new IllegalArgumentException("Поле query обязательно и не может быть пустым");
        }
        return value;
    }

    private static int normalizeLimit(Integer limit) {
        if (limit == null) {
            return DEFAULT_LIMIT;
        }
        return Math.max(MIN_LIMIT, Math.min(MAX_LIMIT, limit));
    }
}
