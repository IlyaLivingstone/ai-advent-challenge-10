package brain.server;

import com.fasterxml.jackson.databind.node.JsonNodeFactory;
import java.math.BigDecimal;
import java.time.Clock;
import java.time.OffsetDateTime;
import java.time.temporal.ChronoUnit;
import java.util.List;
import java.util.Map;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

@RestController
class BalanceController {
    private final JdbcTemplate db;
    private final DeepSeekBalance provider;
    private final Clock clock;
    private final int retentionDays;
    private OffsetDateTime retryAfter;

    @Autowired
    BalanceController(JdbcTemplate db, DeepSeekBalance provider,
                      @Value("${BRAIN_MONITOR_RETENTION_DAYS:30}") int retentionDays) {
        this(db, provider, retentionDays, Clock.systemUTC());
    }

    BalanceController(JdbcTemplate db, DeepSeekBalance provider, int retentionDays, Clock clock) {
        this.db = db;
        this.provider = provider;
        this.retentionDays = retentionDays > 0 ? retentionDays : 30;
        this.clock = clock;
    }

    @GetMapping(MonitoringController.BASE + "/balance")
    Map<String, Object> balance(@RequestParam("from") String from, @RequestParam("to") String to) {
        var window = MonitoringController.Window.parse(from, to);
        var scope = provider.scope();
        var latest = current(scope);
        var start = closest(scope, window.from());
        var end = closest(scope, window.to());
        var result = window.response();
        // Explicit nulls survive the application's NON_NULL serialization policy.
        var balances = JsonNodeFactory.instance.arrayNode();
        for (String currency : List.of("USD", "CNY")) {
            if (latest.amount(currency) == null) continue;
            var row = balances.addObject();
            row.put("currency", currency);
            row.put("total_balance", latest.amount(currency).toPlainString());
            row.put("observed_at", latest.time());
            boolean hasStart = start != null && start.amount(currency) != null;
            boolean hasEnd = end != null && end.amount(currency) != null;
            row.put("from_at", hasStart ? start.time() : null);
            row.put("to_at", hasEnd ? end.time() : null);
            // Net change across the entire account, not the cost of the application's calls.
            row.put("delta", hasStart && hasEnd && start.at.isBefore(end.at)
                    ? end.amount(currency).subtract(start.amount(currency)).toPlainString() : null);
        }
        result.put("balances", balances);
        return result;
    }

    // Single flight per API instance. No DB connection or transaction held during provider I/O.
    private synchronized Snapshot current(byte[] scope) {
        var now = OffsetDateTime.now(clock);
        var cached = find(scope, now.minusMinutes(5), now, now);
        if (cached != null && cached.at.isAfter(now.minusMinutes(5))) return cached;
        if (retryAfter != null && now.isBefore(retryAfter)) throw ApiFailure.unavailable();
        retryAfter = now.plusMinutes(1);
        var amounts = provider.fetch();
        var at = OffsetDateTime.now(clock).truncatedTo(ChronoUnit.MICROS);
        var snapshot = new Snapshot(at, amounts.get("USD"), amounts.get("CNY"));
        db.update("INSERT INTO deepseek_balance(credential_hash,observed_at,usd,cny) VALUES (?,?,?,?)",
                scope, at, snapshot.usd, snapshot.cny);
        db.update("DELETE FROM deepseek_balance WHERE observed_at < ?", at.minusDays(retentionDays));
        return snapshot;
    }

    private Snapshot closest(byte[] scope, OffsetDateTime boundary) {
        return find(scope, boundary.minusMinutes(10), boundary.plusMinutes(10), boundary);
    }

    private Snapshot find(byte[] scope, OffsetDateTime min, OffsetDateTime max, OffsetDateTime target) {
        return db.query("""
                SELECT observed_at, usd, cny FROM deepseek_balance
                WHERE credential_hash = ? AND observed_at BETWEEN ? AND ?
                ORDER BY abs(extract(epoch FROM observed_at - ?::timestamptz)), observed_at LIMIT 1
                """, (rs, i) -> new Snapshot(rs.getObject(1, OffsetDateTime.class), rs.getBigDecimal(2), rs.getBigDecimal(3)),
                scope, min, max, target).stream().findFirst().orElse(null);
    }

    private record Snapshot(OffsetDateTime at, BigDecimal usd, BigDecimal cny) {
        String time() { return at.toInstant().toString(); }
        BigDecimal amount(String currency) { return currency.equals("USD") ? usd : cny; }
    }
}
