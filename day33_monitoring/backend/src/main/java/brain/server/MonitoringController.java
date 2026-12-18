package brain.server;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.JsonNodeFactory;
import java.time.Duration;
import java.time.DateTimeException;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.LinkedHashMap;
import java.util.Map;
import org.springframework.http.ResponseEntity;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.TransactionException;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping(MonitoringController.BASE)
class MonitoringController {
    static final String BASE = "/internal/monitoring/v1";
    private final MonitoringQueries queries;

    MonitoringController(MonitoringQueries queries) { this.queries = queries; }

    @GetMapping("/summary")
    Map<String, Object> summary(@RequestParam("from") String from, @RequestParam("to") String to) {
        return queries.summary(Window.parse(from, to));
    }

    @GetMapping("/top")
    Map<String, Object> top(@RequestParam("from") String from, @RequestParam("to") String to,
                            @RequestParam("by") String by, @RequestParam(name = "group", defaultValue = "attempt") String group,
                            @RequestParam(name = "limit", defaultValue = "5") int limit) {
        if ((!by.equals("cost") && !by.equals("duration")) || (!group.equals("attempt") && !group.equals("turn"))
                || limit < 1 || limit > 20) throw ApiFailure.invalid();
        return queries.top(Window.parse(from, to), by.equals("cost"), group.equals("turn"), limit);
    }

    @ExceptionHandler(TransactionException.class)
    ResponseEntity<?> unavailable(TransactionException ex) { return ResponseEntity.status(503).body(ApiFailure.unavailable().problem); }

    record Window(OffsetDateTime from, OffsetDateTime to) {
        static Window parse(String from, String to) {
            try {
                var start = OffsetDateTime.parse(from).withOffsetSameInstant(ZoneOffset.UTC);
                var end = OffsetDateTime.parse(to).withOffsetSameInstant(ZoneOffset.UTC);
                var width = Duration.between(start, end);
                if (start.getYear() < 1 || end.getYear() > 9999 || width.isNegative() || width.isZero()
                        || width.compareTo(Duration.ofDays(31)) > 0) throw ApiFailure.invalid();
                return new Window(start, end);
            } catch (DateTimeException invalid) { throw ApiFailure.invalid(); }
        }

        Map<String, Object> response() {
            var fields = new LinkedHashMap<String, Object>();
            fields.put("from", from.toInstant().toString());
            fields.put("to", to.toInstant().toString());
            return fields;
        }
    }
}

@Service
class MonitoringQueries {
    private static final String WINDOW = "started_at >= ? AND started_at < ?";
    private final JdbcTemplate db;

    MonitoringQueries(JdbcTemplate db) { this.db = db; }

    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ, timeout = 5)
    public Map<String, Object> summary(MonitoringController.Window w) {
        var result = w.response();
        result.putAll(db.queryForMap("""
                SELECT count(*) attempts, count(DISTINCT turn_id) turns,
                       count(*) FILTER(WHERE status='success') successes, count(*) FILTER(WHERE status='error') errors,
                       count(*) FILTER(WHERE status='cancelled') cancelled, count(*) FILTER(WHERE retry_count>0) retries,
                       sum(input_tokens) input_tokens, sum(output_tokens) output_tokens,
                       sum(cache_hit_tokens) cache_hit_tokens, sum(cache_miss_tokens) cache_miss_tokens,
                       count(*) FILTER(WHERE input_tokens IS NOT NULL AND output_tokens IS NOT NULL) usage_known_attempts,
                       count(input_tokens) input_known_attempts, count(output_tokens) output_known_attempts,
                       count(cache_hit_tokens) cache_hit_known_attempts, count(cache_miss_tokens) cache_miss_known_attempts,
                       count(cost_usd) cost_known_attempts, sum(cost_usd) cost_usd
                  FROM llm_attempt WHERE
                """ + WINDOW, w.from(), w.to()));
        result.put("duration_ms", db.queryForMap("""
                SELECT avg(duration_ms) avg, percentile_cont(0.5) WITHIN GROUP (ORDER BY duration_ms) p50,
                       percentile_cont(0.95) WITHIN GROUP (ORDER BY duration_ms) p95,
                       percentile_cont(0.99) WITHIN GROUP (ORDER BY duration_ms) p99, max(duration_ms) max
                  FROM llm_attempt WHERE status <> 'cancelled' AND
                """ + WINDOW, w.from(), w.to()));
        result.put("errors_by_type", breakdown("""
                SELECT error_type, count(*) n FROM llm_attempt WHERE status='error' AND
                """ + WINDOW + " GROUP BY error_type ORDER BY error_type", w, "error_type"));
        result.put("latest_invalid_response", latestInvalidResponse(w));
        result.put("tools", breakdown("""
                SELECT t.tool, count(*) FILTER(WHERE t.status='success') success,
                       count(*) FILTER(WHERE t.status='error') error
                  FROM llm_tool_execution t JOIN llm_attempt a USING(request_id) WHERE
                """ + WINDOW + " GROUP BY t.tool ORDER BY t.tool", w, "tool"));
        result.put("cost_by_model", breakdown("""
                SELECT model, sum(cost_usd) cost_usd, count(cost_usd) cost_known_attempts, count(*) attempts
                  FROM llm_attempt WHERE
                """ + WINDOW + " GROUP BY model ORDER BY model", w, "model"));
        return result;
    }

    // The failed attempt belongs to [from,to); its tool and retry may straddle either boundary.
    private JsonNode latestInvalidResponse(MonitoringController.Window w) {
        return db.query("""
                SELECT a.started_at, a.model, a.operation, a.duration_ms, a.http_status, a.error_detail, a.retry_count,
                       a.size_limit_kind, a.observed_size, a.size_limit,
                       (SELECT t.tool FROM llm_tool_execution t
                         WHERE t.turn_id = a.turn_id AND t.status = 'success' AND t.finished_at <= a.started_at
                         ORDER BY t.finished_at DESC, t.execution_id DESC LIMIT 1) previous_tool,
                       (SELECT r.status FROM llm_attempt r
                         WHERE r.call_id = a.call_id AND r.retry_count > a.retry_count
                         ORDER BY r.retry_count LIMIT 1) retry_status
                  FROM llm_attempt a WHERE a.error_type = 'invalid_response' AND
                """ + WINDOW + " ORDER BY a.started_at DESC, a.request_id DESC LIMIT 1", rs -> {
            // Explicit nulls are part of this contract despite the application's NON_NULL default.
            var json = JsonNodeFactory.instance;
            if (!rs.next()) return json.nullNode();
            return json.objectNode()
                    .put("started_at", rs.getObject("started_at", OffsetDateTime.class).toInstant().toString())
                    .put("model", rs.getString("model"))
                    .put("operation", rs.getString("operation"))
                    .put("duration_ms", rs.getLong("duration_ms"))
                    .put("http_status", rs.getObject("http_status", Integer.class))
                    .put("detail", rs.getString("error_detail"))
                    .put("size_limit_kind", rs.getString("size_limit_kind"))
                    .put("observed_size", rs.getObject("observed_size", Long.class))
                    .put("size_limit", rs.getObject("size_limit", Long.class))
                    .put("previous_tool", rs.getString("previous_tool"))
                    .put("retry_count", rs.getInt("retry_count"))
                    .put("retry_status", rs.getString("retry_status"));
        }, w.from(), w.to());
    }

    private Map<String, Object> breakdown(String sql, MonitoringController.Window w, String key) {
        var fields = new LinkedHashMap<String, Object>();
        for (var row : db.queryForList(sql, w.from(), w.to())) {
            var label = row.remove(key).toString();
            fields.put(label, key.equals("error_type") ? row.get("n") : row);
        }
        return fields;
    }

    @Transactional(readOnly = true, timeout = 5)
    public Map<String, Object> top(MonitoringController.Window w, boolean cost, boolean turns, int limit) {
        var response = w.response();
        // Insert only constant identifiers selected by validated enums, never request text.
        String order = cost ? "cost_usd" : "duration_ms";
        String sql;
        if (turns) {
            sql = """
                  SELECT turn_id, count(*) attempts, count(cost_usd) cost_known_attempts, sum(cost_usd) cost_usd,
                         sum(duration_ms) duration_ms FROM llm_attempt WHERE turn_id IS NOT NULL AND
                  """ + WINDOW + " GROUP BY turn_id" + (cost ? " HAVING count(cost_usd)>0" : "")
                    + " ORDER BY " + order + " DESC, turn_id LIMIT ?";
        } else {
            sql = """
                  SELECT request_id, turn_id, model, operation, status, duration_ms, cost_usd FROM llm_attempt WHERE
                  """ + WINDOW + " AND " + order + " IS NOT NULL ORDER BY " + order + " DESC, request_id LIMIT ?";
        }
        response.put("items", db.queryForList(sql, w.from(), w.to(), limit));
        return response;
    }
}
