package brain.server;

import java.math.BigDecimal;
import java.time.Instant;
import java.time.LocalDate;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.TransactionTemplate;

@Component
final class LlmLedger {
    private final JdbcTemplate db;
    private final TransactionTemplate independent;

    LlmLedger(JdbcTemplate db, PlatformTransactionManager transactions) {
        this.db = db;
        independent = new TransactionTemplate(transactions);
        independent.setPropagationBehavior(TransactionDefinition.PROPAGATION_REQUIRES_NEW);
        independent.setTimeout(2);
    }

    boolean reserve(LocalDate day, BigDecimal amount, BigDecimal ceiling) {
        if (amount.compareTo(ceiling) > 0) return false;
        return Boolean.TRUE.equals(independent.execute(tx -> db.update("""
                INSERT INTO llm_daily_budget AS budget(utc_day, charged_usd) VALUES (?,?)
                ON CONFLICT (utc_day) DO UPDATE SET charged_usd=budget.charged_usd + EXCLUDED.charged_usd
                WHERE budget.charged_usd + EXCLUDED.charged_usd <= ?
                """, day, amount, ceiling) == 1));
    }

    void reconcile(LocalDate day, BigDecimal delta) {
        if (delta.signum() != 0) independent.executeWithoutResult(tx -> db.update(
                "UPDATE llm_daily_budget SET charged_usd=charged_usd+? WHERE utc_day=?", delta, day));
    }

    BigDecimal charged(LocalDate day) {
        return independent.execute(tx -> db.query("SELECT charged_usd FROM llm_daily_budget WHERE utc_day=?",
                (r, i) -> r.getBigDecimal(1), day).stream().findFirst().orElse(BigDecimal.ZERO));
    }

    /** Returns the existing window's expiry on rejection, null on an admitted logical request. */
    Instant admitUser(UUID owner, Instant now, long windowSeconds, int maxRequests) {
        var current = now.atOffset(ZoneOffset.UTC);
        var expires = current.plusSeconds(windowSeconds);
        return independent.execute(tx -> {
            int admitted = db.update("""
                    INSERT INTO llm_user_window AS limiter(owner_id,expires_at,requests) VALUES (?,?,1)
                    ON CONFLICT (owner_id) DO UPDATE
                    SET expires_at=CASE WHEN limiter.expires_at <= ? THEN EXCLUDED.expires_at ELSE limiter.expires_at END,
                        requests=CASE WHEN limiter.expires_at <= ? THEN 1 ELSE limiter.requests+1 END
                    WHERE limiter.expires_at <= ? OR limiter.requests < ?
                    """, owner, expires, current, current, current, maxRequests);
            return admitted == 1 ? null : db.queryForObject("SELECT expires_at FROM llm_user_window WHERE owner_id=?",
                    (r, i) -> r.getObject(1, OffsetDateTime.class).toInstant(), owner);
        });
    }
}
