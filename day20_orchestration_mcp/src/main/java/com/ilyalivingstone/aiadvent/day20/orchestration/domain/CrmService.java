package com.ilyalivingstone.aiadvent.day20.orchestration.domain;

import java.time.Instant;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.atomic.AtomicInteger;
import org.springframework.stereotype.Service;

/**
 * Детерминированный in-memory mock CRM (данные crm-MCP).
 *
 * <p>Клиенты и тикеты фиксированы; единственная изменяемая операция —
 * {@link #createTicket}, её время вычисляется от фиксированной базовой отметки и
 * порядкового номера, без {@code now()} и случайности.</p>
 */
@Service
public class CrmService {

    public static final List<String> TICKET_STATUSES = List.of("open", "pending", "closed");
    public static final List<String> TICKET_PRIORITIES = List.of("low", "normal", "high");

    private static final Instant TICKET_BASE = Instant.parse("2026-11-23T10:00:00Z");
    private static final Instant SEED_BASE = Instant.parse("2026-11-20T09:00:00Z");

    private final Map<String, CrmCustomer> customers = new LinkedHashMap<>();
    private final Map<String, CrmTicket> tickets = new LinkedHashMap<>();
    private final AtomicInteger ticketSequence = new AtomicInteger(3007);
    private final Object lock = new Object();

    public CrmService() {
        seedCustomers();
        seedTickets();
    }

    /** Поиск клиентов по id/name/contact/email; порядок — порядок каталога. */
    public List<CrmCustomer> search(String query, Integer limit) {
        String needle = requireQuery(query);
        int effectiveLimit = normalizeLimit(limit);
        String lower = needle.toLowerCase(Locale.ROOT);
        List<CrmCustomer> matches = new ArrayList<>();
        synchronized (lock) {
            for (CrmCustomer customer : customers.values()) {
                if (matchesCustomer(customer, lower)) {
                    matches.add(withOpenTickets(customer));
                    if (matches.size() >= effectiveLimit) {
                        break;
                    }
                }
            }
        }
        return List.copyOf(matches);
    }

    public CrmCustomer get(String customerId) {
        String id = requireId(customerId);
        synchronized (lock) {
            CrmCustomer customer = customers.get(id);
            if (customer == null) {
                throw new CrmNotFoundException(id);
            }
            return withOpenTickets(customer);
        }
    }

    public List<CrmTicket> tickets(String customerId) {
        String id = requireId(customerId);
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
        String id = requireId(customerId);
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
                    "T-" + sequence,
                    id,
                    cleanSubject,
                    "open",
                    cleanPriority,
                    TICKET_BASE.plusSeconds(60L * (sequence - 3007)).toString()
            );
            tickets.put(ticket.id(), ticket);
            return ticket;
        }
    }

    public Map<String, Object> summary() {
        synchronized (lock) {
            Map<String, Integer> ticketsByStatus = new LinkedHashMap<>();
            TICKET_STATUSES.forEach(status -> ticketsByStatus.put(status, 0));
            tickets.values().forEach(ticket -> ticketsByStatus.merge(ticket.status(), 1, Integer::sum));
            Map<String, Object> view = new LinkedHashMap<>();
            view.put("customers", customers.size());
            view.put("tickets", tickets.size());
            view.put("ticketsByStatus", ticketsByStatus);
            return view;
        }
    }

    public List<CrmCustomer> all() {
        synchronized (lock) {
            return customers.values().stream().map(this::withOpenTickets).toList();
        }
    }

    private CrmCustomer withOpenTickets(CrmCustomer customer) {
        int open = (int) tickets.values().stream()
                .filter(ticket -> ticket.customerId().equals(customer.id())
                        && !"closed".equals(ticket.status()))
                .count();
        return customer.withOpenTickets(open);
    }

    private static boolean matchesCustomer(CrmCustomer customer, String lowerQuery) {
        return customer.id().toLowerCase(Locale.ROOT).contains(lowerQuery)
                || customer.name().toLowerCase(Locale.ROOT).contains(lowerQuery)
                || customer.contact().toLowerCase(Locale.ROOT).contains(lowerQuery)
                || customer.email().toLowerCase(Locale.ROOT).contains(lowerQuery);
    }

    private static String requireQuery(String query) {
        String value = query == null ? "" : query.strip();
        if (value.isEmpty()) {
            throw new CrmValidationException("Поле query обязательно и не может быть пустым");
        }
        return value;
    }

    private static String requireId(String customerId) {
        String id = customerId == null ? "" : customerId.strip();
        if (id.isEmpty()) {
            throw new CrmValidationException("Поле customerId обязательно и не может быть пустым");
        }
        if (id.length() > 64) {
            throw new CrmValidationException("Поле customerId длиннее 64 символов");
        }
        return id;
    }

    private static int normalizeLimit(Integer limit) {
        if (limit == null) {
            return 5;
        }
        return Math.max(1, Math.min(20, limit));
    }

    private void seedCustomers() {
        addCustomer(new CrmCustomer("C-2001", "ООО «Атлас»", "Анна Смирнова",
                "anna@atlas.example", "enterprise", "active", "2024-03-12", 0));
        addCustomer(new CrmCustomer("C-2002", "ООО «Пульс»", "Илья Котов",
                "ilya@pulse.example", "team", "active", "2024-06-01", 0));
        addCustomer(new CrmCustomer("C-2003", "ООО «Вектор»", "Мария Лебедева",
                "maria@vector.example", "enterprise", "paused", "2023-11-20", 0));
        addCustomer(new CrmCustomer("C-2004", "ООО «Поддержка+»", "Олег Петров",
                "oleg@supportplus.example", "pro", "active", "2025-01-15", 0));
        addCustomer(new CrmCustomer("C-2005", "ООО «Партнёр»", "Нина Орлова",
                "nina@partner.example", "trial", "trial", "2025-09-02", 0));
    }

    private void seedTickets() {
        addTicket(new CrmTicket("T-3001", "C-2001", "Не приходят уведомления о сделках",
                "open", "high", SEED_BASE.toString()));
        addTicket(new CrmTicket("T-3002", "C-2001", "Импорт контактов из CSV",
                "pending", "normal", SEED_BASE.plusSeconds(3600).toString()));
        addTicket(new CrmTicket("T-3003", "C-2002", "Нужен доступ к BI-дашборду",
                "open", "normal", SEED_BASE.plusSeconds(7200).toString()));
        addTicket(new CrmTicket("T-3004", "C-2003", "Ошибка миграции справочников",
                "open", "high", SEED_BASE.plusSeconds(10800).toString()));
        addTicket(new CrmTicket("T-3005", "C-2004", "Продлить ночную смену поддержки",
                "pending", "low", SEED_BASE.plusSeconds(14400).toString()));
        addTicket(new CrmTicket("T-3006", "C-2005", "Согласовать условия партнёрства",
                "closed", "normal", SEED_BASE.plusSeconds(18000).toString()));
    }

    private void addCustomer(CrmCustomer customer) {
        customers.put(customer.id(), customer);
    }

    private void addTicket(CrmTicket ticket) {
        tickets.put(ticket.id(), ticket);
    }
}
