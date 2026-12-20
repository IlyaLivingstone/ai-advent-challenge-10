package brain.server;

import brain.NoteRules;
import brain.api.Info;
import brain.api.TaskPriority;
import brain.api.TaskWrite;
import brain.api.UserTask;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.security.MessageDigest;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.LocalDate;
import java.time.format.DateTimeParseException;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.UUID;
import java.util.function.BiPredicate;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

@Service
class TaskStore {
    record AgentFilter(String query, UUID noteId, Boolean done, LocalDate dueDate, TaskPriority priority) {}
    private static final int AGENT_PAGE_SIZE = 10;
    private record Request(UUID task, String operation, byte[] fingerprint) {}
    private record Fingerprint(UUID id, String operation, long baseVersion, TaskWrite body) {}
    private record Row(long cursor, UUID id, long version, UserTask task, boolean removed) {}
    private static final String AGENT_VISIBLE = """
            FROM tasks t WHERE t.owner_id=? AND NOT t.deleted AND (t.note_id IS NULL OR EXISTS (
                SELECT 1 FROM notes n WHERE n.owner_id=t.owner_id AND n.id=t.note_id
                AND NOT n.deleted AND NOT n.private_note))
            """;

    private final JdbcTemplate db;
    private final ObjectMapper json;
    private final ApplicationEventPublisher events;

    TaskStore(JdbcTemplate db, ObjectMapper json, ApplicationEventPublisher events) {
        this.db = db;
        this.json = json;
        this.events = events;
    }

    List<UserTask> list(UUID owner) {
        return db.query("SELECT * FROM tasks WHERE owner_id=? AND NOT deleted ORDER BY updated_at DESC, id",
                this::read, owner).stream().map(row -> row.task).toList();
    }

    @Transactional(readOnly = true, timeout = 3)
    public UserTask agentTask(UUID owner, UUID id) {
        return db.query("SELECT t.* " + AGENT_VISIBLE + " AND t.id=?", this::read, owner, id)
                .stream().map(Row::task).findFirst().orElse(null);
    }

    @Transactional(readOnly = true, timeout = 3)
    public long agentTasks(UUID owner, AgentFilter filter, BiPredicate<Long, UserTask> accept) {
        var where = new StringBuilder(AGENT_VISIBLE);
        var args = new ArrayList<Object>();
        args.add(owner);
        if (filter.query() != null) {
            where.append(" AND (strpos(lower(t.title),lower(?))>0 OR strpos(lower(t.description),lower(?))>0)");
            args.add(filter.query());
            args.add(filter.query());
        }
        if (filter.noteId() != null) { where.append(" AND t.note_id=?"); args.add(filter.noteId()); }
        if (filter.done() != null) { where.append(" AND t.done=?"); args.add(filter.done()); }
        if (filter.dueDate() != null) { where.append(" AND t.due_date=?"); args.add(filter.dueDate()); }
        if (filter.priority() != null) { where.append(" AND t.priority=?"); args.add(filter.priority().name()); }
        if (accept == null) {
            return db.queryForObject("SELECT count(*) " + where, Long.class, args.toArray());
        }
        // PostgreSQL fetches cursor pages in this transaction, all on the same snapshot as the count.
        String sql = "SELECT t.*, count(*) OVER () AS total " + where + " ORDER BY t.updated_at DESC,t.id";
        return db.query(sql, ps -> {
            ps.setFetchSize(AGENT_PAGE_SIZE);
            for (int i = 0; i < args.size(); i++) ps.setObject(i + 1, args.get(i));
        }, rs -> {
            var seen = new HashSet<UUID>();
            long count = 0;
            while (rs.next()) {
                if (seen.isEmpty()) count = rs.getLong("total");
                var task = read(rs, seen.size()).task();
                if (seen.add(task.id()) && !accept.test(count, task)) break;
            }
            return count;
        });
    }

    @Transactional
    public UserTask save(UUID owner, UUID id, UUID key, TaskWrite body) {
        validate(body);
        lockOwner(owner);
        var existing = row(owner, id, true);
        var hash = fingerprint(id, "save", body.baseVersion(), body);
        if (replayed(owner, key, id, "save", hash)) return visible(existing);
        if (existing != null && existing.removed) throw ApiFailure.missing();
        checkVersion(body.baseVersion(), existing);
        if (body.noteId() != null) lockNote(owner, body.noteId());

        long cursor = next(owner);
        if (existing == null) {
            int inserted = db.update(con -> {
                var ps = con.prepareStatement("""
                        INSERT INTO tasks(owner_id,id,version,cursor,title,description,due_date,priority,done,note_id,updated_at,deleted)
                        VALUES (?,?,1,?,?,?,?,?,?,?,now(),false)
                        ON CONFLICT(id) DO NOTHING
                        """);
                ps.setObject(1, owner);
                ps.setObject(2, id);
                ps.setLong(3, cursor);
                writeFields(ps, 4, body);
                return ps;
            });
            // A UUID already owned by another account must not reveal its owner.
            if (inserted == 0) throw ApiFailure.missing();
        } else {
            db.update(con -> {
                var ps = con.prepareStatement("""
                        UPDATE tasks SET version=version+1,cursor=?,title=?,description=?,due_date=?,priority=?,done=?,
                            note_id=?,updated_at=now() WHERE owner_id=? AND id=? AND NOT deleted
                        """);
                ps.setLong(1, cursor);
                writeFields(ps, 2, body);
                ps.setObject(8, owner);
                ps.setObject(9, id);
                return ps;
            });
        }
        remember(owner, key, id, "save", hash);
        if (existing != null) events.publishEvent(new AgentSources.Changed(owner, id, true));
        signal(owner, cursor);
        return row(owner, id, false).task;
    }

    @Transactional
    public Info delete(UUID owner, UUID id, UUID key, long base) {
        NoteValidation.counter(base);
        lockOwner(owner);
        var existing = row(owner, id, true);
        var hash = fingerprint(id, "delete", base, null);
        if (replayed(owner, key, id, "delete", hash)) {
            if (existing == null) throw ApiFailure.missing();
            return deletedInfo(existing);
        }
        if (existing == null || existing.removed) throw ApiFailure.missing();
        checkVersion(base, existing);

        long cursor = next(owner);
        db.update("""
                UPDATE tasks SET version=version+1,cursor=?,title='',description=NULL,due_date=NULL,priority='NORMAL',
                    done=true,note_id=NULL,updated_at=now(),deleted=true WHERE owner_id=? AND id=? AND NOT deleted
                """, cursor, owner, id);
        db.update("""
                UPDATE agent_proposals SET state='STALE',payload=NULL
                WHERE owner_id=? AND state='PENDING' AND jsonb_exists(payload->'tasks', ?)
                """, owner, id.toString());
        remember(owner, key, id, "delete", hash);
        events.publishEvent(new AgentSources.Changed(owner, id, true));
        signal(owner, cursor);
        return new Info("DELETED", String.valueOf(existing.version + 1));
    }

    static void validate(TaskWrite body) {
        if (body == null || body.baseVersion() == null) throw ApiFailure.invalid();
        NoteValidation.counter(body.baseVersion());
        if (body.title() == null || body.title().isBlank() || !NoteValidation.storable(body.title(), 2000)
                || !NoteValidation.storable(body.description(), 10_000)
                || body.priority() == null || body.done() == null) throw ApiFailure.invalid();
        if (body.dueDate() != null) date(body.dueDate());
    }

    static LocalDate date(String value) {
        try {
            if (!value.matches("[0-9]{4}-[0-9]{2}-[0-9]{2}")) throw ApiFailure.invalid();
            var date = LocalDate.parse(value);
            if (date.getYear() == 0) throw ApiFailure.invalid();
            return date;
        } catch (DateTimeParseException ex) {
            throw ApiFailure.invalid();
        }
    }

    private void lockOwner(UUID owner) {
        if (db.query("SELECT id FROM brain_users WHERE id=? FOR UPDATE", (rs, i) -> rs.getObject(1), owner).isEmpty()) {
            throw ApiFailure.unauthorized();
        }
    }

    private void lockNote(UUID owner, UUID noteId) {
        var found = db.query("SELECT id FROM notes WHERE owner_id=? AND id=? AND NOT deleted FOR SHARE",
                (rs, i) -> rs.getObject(1), owner, noteId);
        if (found.isEmpty()) throw ApiFailure.invalid();
    }

    private Row row(UUID owner, UUID id, boolean lock) {
        return db.query("SELECT * FROM tasks WHERE owner_id=? AND id=?" + (lock ? " FOR UPDATE" : ""),
                this::read, owner, id).stream().findFirst().orElse(null);
    }

    private Row read(ResultSet rs, int index) throws SQLException {
        long cursor = rs.getLong("cursor");
        long version = rs.getLong("version");
        UUID id = rs.getObject("id", UUID.class);
        if (rs.getBoolean("deleted")) return new Row(cursor, id, version, null, true);
        LocalDate due = rs.getObject("due_date", LocalDate.class);
        return new Row(cursor, id, version, new UserTask(id, version, rs.getString("title"),
                rs.getString("description"), due == null ? null : due.toString(),
                TaskPriority.valueOf(rs.getString("priority")), rs.getBoolean("done"),
                rs.getObject("note_id", UUID.class), rs.getTimestamp("updated_at").toInstant()), false);
    }

    private static void writeFields(java.sql.PreparedStatement ps, int pos, TaskWrite body) throws SQLException {
        ps.setString(pos++, body.title());
        ps.setString(pos++, body.description());
        if (body.dueDate() == null) ps.setObject(pos++, null);
        else ps.setObject(pos++, LocalDate.parse(body.dueDate()));
        ps.setString(pos++, body.priority().name());
        ps.setBoolean(pos++, body.done());
        ps.setObject(pos, body.noteId());
    }

    private long next(UUID owner) {
        return db.queryForObject("UPDATE brain_users SET cursor=cursor+1 WHERE id=? RETURNING cursor", Long.class, owner);
    }

    private boolean replayed(UUID owner, UUID key, UUID id, String operation, byte[] hash) {
        var previous = db.query("SELECT task_id,operation,fingerprint FROM task_requests WHERE owner_id=? AND request_id=?",
                (rs, i) -> new Request(rs.getObject(1, UUID.class), rs.getString(2), rs.getBytes(3)), owner, key)
                .stream().findFirst().orElse(null);
        if (previous == null) return false;
        if (!previous.task.equals(id) || !previous.operation.equals(operation)
                || (previous.fingerprint != null && !MessageDigest.isEqual(previous.fingerprint, hash))) {
            throw ApiFailure.conflict(null);
        }
        if (previous.fingerprint == null) throw ApiFailure.missing();
        return true;
    }

    private void remember(UUID owner, UUID key, UUID id, String operation, byte[] hash) {
        db.update("INSERT INTO task_requests(owner_id,request_id,task_id,operation,fingerprint) VALUES(?,?,?,?,?)",
                owner, key, id, operation, hash);
    }

    private byte[] fingerprint(UUID id, String operation, long base, TaskWrite body) {
        try {
            return Credentials.hash(json.writeValueAsString(new Fingerprint(id, operation, base, body)));
        } catch (JsonProcessingException ex) {
            throw new IllegalStateException("Cannot encode task request", ex);
        }
    }

    private void signal(UUID owner, long cursor) {
        events.publishEvent(new NoteStore.Updated(owner, cursor));
    }

    private static UserTask visible(Row row) {
        if (row == null || row.removed) throw ApiFailure.missing();
        return row.task;
    }

    private static void checkVersion(long base, Row row) {
        if (!NoteRules.matchesVersion(base, row == null ? 0 : row.version)) {
            throw ApiFailure.conflict(null);
        }
    }

    private static Info deletedInfo(Row row) {
        return new Info("DELETED", String.valueOf(row.removed ? row.version : row.version + 1));
    }
}
