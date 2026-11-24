package com.ilyalivingstone.aiadvent.day17.crm;

import java.time.Instant;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.atomic.AtomicInteger;
import org.springframework.stereotype.Service;

/**
 * Детерминированный in-memory mock CRM API.
 *
 * <p>Набор клиентов и тикетов фиксирован и создаётся при старте, поэтому
 * ответы воспроизводимы в тестах и демо. Единственная изменяемая операция —
 * создание тикета; её время тоже вычисляется детерминированно от фиксированной
 * базовой отметки и порядкового номера.</p>
 */
@Service
public class CrmService {

    public static final List<String> CUSTOMER_STATUSES = List.of("active", "trial", "paused", "churned");
    public static final List<String> TICKET_STATUSES = List.of("open", "pending", "closed");
    public static final List<String> TICKET_PRIORITIES = List.of("low", "normal", "high");

    private static final Instant NEW_TICKET_BASE = Instant.parse("2026-11-24T12:00:00Z");

    private final Map<String, CrmCustomer> customers = new LinkedHashMap<>();
    private final Map<String, CrmTicket> tickets = new LinkedHashMap<>();
    private final AtomicInteger ticketSequence = new AtomicInteger(2007);
    private final Object lock = new Object();

    public CrmService() {
        seed();
    }

    /** Список клиентов; {@code status=null/blank} — все статусы. */
    public List<CrmCustomer> customers(String status) {
        String filter = status == null ? "" : status.strip().toLowerCase(Locale.ROOT);
        if (!filter.isEmpty() && !CUSTOMER_STATUSES.contains(filter)) {
            throw new CrmValidationException("Неизвестный status: " + status
                    + ". Допустимые значения: " + String.join(", ", CUSTOMER_STATUSES));
        }
        List<CrmCustomer> result = new ArrayList<>();
        synchronized (lock) {
            for (CrmCustomer customer : customers.values()) {
                if (filter.isEmpty() || customer.status().equals(filter)) {
                    result.add(withOpenTickets(customer));
                }
            }
        }
        return List.copyOf(result);
    }

    public CrmCustomer customer(String customerId) {
        String id = requireId(customerId, "customerId");
        synchronized (lock) {
            CrmCustomer customer = customers.get(id);
            if (customer == null) {
                throw new CrmNotFoundException(id);
            }
            return withOpenTickets(customer);
        }
    }

    /** Тикеты клиента в детерминированном порядке создания. */
    public List<CrmTicket> tickets(String customerId) {
        String id = requireId(customerId, "customerId");
        synchronized (lock) {
            if (!customers.containsKey(id)) {
                throw new CrmNotFoundException(id);
            }
            return tickets.values().stream()
                    .filter(ticket -> ticket.customerId().equals(id))
                    .toList();
        }
    }

    public CrmTicket createTicket(String customerId, String subject, String priority) {
        String id = requireId(customerId, "customerId");
        String cleanSubject = subject == null ? "" : subject.strip();
        if (cleanSubject.length() < 3 || cleanSubject.length() > 200) {
            throw new CrmValidationException("subject должен содержать от 3 до 200 символов");
        }
        String cleanPriority = priority == null || priority.isBlank()
                ? "normal" : priority.strip().toLowerCase(Locale.ROOT);
        if (!TICKET_PRIORITIES.contains(cleanPriority)) {
            throw new CrmValidationException("Неизвестный priority: " + priority
                    + ". Допустимые значения: " + String.join(", ", TICKET_PRIORITIES));
        }
        synchronized (lock) {
            CrmCustomer customer = customers.get(id);
            if (customer == null) {
                throw new CrmNotFoundException(id);
            }
            int sequence = ticketSequence.getAndIncrement();
            CrmTicket ticket = new CrmTicket(
                    "T-" + sequence, id, cleanSubject, "open", cleanPriority,
                    NEW_TICKET_BASE.plusSeconds(60L * (sequence - 2007)).toString(),
                    customer.name()
            );
            tickets.put(ticket.id(), ticket);
            return ticket;
        }
    }

    /** Сводка mock API для health/status и MCP-инструмента crm_summary. */
    public Map<String, Object> summary() {
        synchronized (lock) {
            Map<String, Integer> byStatus = new LinkedHashMap<>();
            CUSTOMER_STATUSES.forEach(status -> byStatus.put(status, 0));
            customers.values().forEach(customer -> byStatus.merge(customer.status(), 1, Integer::sum));
            Map<String, Integer> ticketsByStatus = new LinkedHashMap<>();
            TICKET_STATUSES.forEach(status -> ticketsByStatus.put(status, 0));
            tickets.values().forEach(ticket -> ticketsByStatus.merge(ticket.status(), 1, Integer::sum));
            Map<String, Object> view = new LinkedHashMap<>();
            view.put("customers", customers.size());
            view.put("tickets", tickets.size());
            view.put("customersByStatus", byStatus);
            view.put("ticketsByStatus", ticketsByStatus);
            view.put("source", "in-memory deterministic mock CRM");
            view.put("updatedAt", NEW_TICKET_BASE.plusSeconds(60L * ticketSequence.get()).toString());
            return view;
        }
    }

    public Set<String> customerIds() {
        synchronized (lock) {
            return Set.copyOf(customers.keySet());
        }
    }

    private CrmCustomer withOpenTickets(CrmCustomer customer) {
        int open = (int) tickets.values().stream()
                .filter(ticket -> ticket.customerId().equals(customer.id()) && !"closed".equals(ticket.status()))
                .count();
        return customer.withOpenTickets(open);
    }

    private static String requireId(String value, String field) {
        String id = value == null ? "" : value.strip();
        if (id.isEmpty()) {
            throw new CrmValidationException("Поле " + field + " обязательно и не может быть пустым");
        }
        if (id.length() > 64) {
            throw new CrmValidationException("Поле " + field + " длиннее 64 символов");
        }
        return id;
    }

    private void seed() {
        addCustomer(new CrmCustomer("C-1001", "Анна Петрова", "ООО «Ромашка»",
                "anna.petrova@romashka.example", "active", "pro", "2024-03-12",
                List.of("vip", "support"), 0));
        addCustomer(new CrmCustomer("C-1002", "Игорь Соколов", "ИП Соколов",
                "igor@sokolov.example", "trial", "free", "2026-11-02",
                List.of("new"), 0));
        addCustomer(new CrmCustomer("C-1003", "Мария Ким", "ООО «Вектор»",
                "maria.kim@vector.example", "active", "enterprise", "2023-06-30",
                List.of("vip", "integration"), 0));
        addCustomer(new CrmCustomer("C-1004", "Павел Орлов", "Кофейня «Зерно»",
                "pavel@zerno.example", "paused", "pro", "2024-09-15",
                List.of("paused-billing"), 0));
        addCustomer(new CrmCustomer("C-1005", "Ольга Смирнова", "ООО «Закат»",
                "olga@zakat.example", "churned", "free", "2022-01-10",
                List.of("churn-survey"), 0));

        addTicket(new CrmTicket("T-2001", "C-1001", "Не приходит отчёт по API",
                "open", "high", "2026-11-20T09:00:00Z", "Анна Петрова"));
        addTicket(new CrmTicket("T-2002", "C-1001", "Уточнить лимиты тарифа pro",
                "closed", "normal", "2026-11-05T13:30:00Z", "Анна Петрова"));
        addTicket(new CrmTicket("T-2003", "C-1003", "Настроить SSO для 200 сотрудников",
                "open", "normal", "2026-11-18T08:15:00Z", "Мария Ким"));
        addTicket(new CrmTicket("T-2004", "C-1004", "Приостановка списаний до декабря",
                "pending", "low", "2026-11-12T16:40:00Z", "Павел Орлов"));
        addTicket(new CrmTicket("T-2005", "C-1005", "Экспорт архива перед закрытием",
                "closed", "high", "2026-10-28T11:05:00Z", "Ольга Смирнова"));
        addTicket(new CrmTicket("T-2006", "C-1002", "Помощь с пробным периодом",
                "open", "normal", "2026-11-22T10:20:00Z", "Игорь Соколов"));
    }

    private void addCustomer(CrmCustomer customer) {
        customers.put(customer.id(), customer);
    }

    private void addTicket(CrmTicket ticket) {
        tickets.put(ticket.id(), ticket);
    }
}
