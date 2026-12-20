package brain.server;

import brain.Knowledge;
import brain.NoteRules;
import brain.api.*;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.sql.Array;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.security.MessageDigest;
import java.util.List;
import java.util.UUID;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

@Service
class NoteStore {
    static final int PAGE_SIZE = 100;
    record Updated(UUID owner, long cursor) {}
    record Row(long cursor, UUID id, long version, Note note) {
        boolean deleted() { return note == null; }
        Change change() { return new Change(cursor, id, version, deleted(), note); }
    }
    private record Request(UUID note, String operation, byte[] fingerprint) {}
    private record Fingerprint(UUID id, String operation, long baseVersion, NoteWrite body) {}
    private static final TypeReference<List<Todo>> TASKS = new TypeReference<>() {};
    private static final String ACTIVE_FILTER = " WHERE owner_id=? AND id=?";
    private final JdbcTemplate db;
    private final ObjectMapper json;
    private final ObjectProvider<Knowledge> knowledge;
    private final ApplicationEventPublisher events;

    NoteStore(JdbcTemplate db, ObjectMapper json, ObjectProvider<Knowledge> knowledge, ApplicationEventPublisher events) {
        this.db = db;
        this.json = json;
        this.knowledge = knowledge;
        this.events = events;
    }

    Note get(UUID owner, UUID id) { return visible(row(owner, id, false)); }

    Page sync(UUID owner, long after) {
        NoteValidation.counter(after);
        var rows = db.query("SELECT * FROM notes WHERE owner_id=? AND cursor>? ORDER BY cursor LIMIT ?",
                this::read, owner, after, PAGE_SIZE + 1);
        boolean more = rows.size() > PAGE_SIZE;
        var changes = rows.stream().limit(PAGE_SIZE).map(Row::change).toList();
        long cursor = changes.isEmpty() ? after : changes.getLast().cursor();
        return new Page(changes, cursor, more);
    }

    @Transactional
    public Note save(UUID owner, UUID id, UUID key, NoteWrite body) {
        NoteValidation.write(body);
        lockOwner(owner);
        var existing = row(owner, id, true);
        var hash = fingerprint(id, "save", body.baseVersion(), body);
        if (replayed(owner, key, id, "save", hash, existing)) return visible(existing);
        if (existing != null && existing.deleted()) throw ApiFailure.missing();
        checkVersion(body.baseVersion(), existing);
        long cursor = next(owner);
        var status = NoteRules.allowCloud(body.privateNote(), false) ? Processing.PENDING : Processing.PRIVATE;
        if (existing == null) {
            int inserted = db.update(con -> {
                var ps = con.prepareStatement("""
                        INSERT INTO notes(owner_id,id,version,cursor,text,title,tags,category,private_note,archived,favorite,
                            tasks,status,created_at,updated_at) VALUES (?,?,1,?,?,?,?,?,?,?,?,?::jsonb,?,now(),now())
                        ON CONFLICT(id) DO NOTHING
                        """);
                ps.setObject(1, owner);
                ps.setObject(2, id);
                ps.setLong(3, cursor);
                writeFields(ps, 4, body, status);
                return ps;
            });
            // A globally reserved UUID must not reveal which account owns it.
            if (inserted == 0) throw ApiFailure.missing();
        } else {
            forget(owner, id);
            db.update(con -> {
                var ps = con.prepareStatement("""
                        UPDATE notes SET version=version+1,cursor=?,text=?,title=?,tags=?,category=?,private_note=?,archived=?,
                            favorite=?,tasks=?::jsonb,status=?,updated_at=now(),summary=NULL,search_terms='{}',failure=NULL
                        WHERE owner_id=? AND id=?
                        """);
                ps.setLong(1, cursor);
                writeFields(ps, 2, body, status);
                ps.setObject(11, owner);
                ps.setObject(12, id);
                return ps;
            });
        }
        var result = row(owner, id, false);
        if (status == Processing.PENDING) enqueue(owner, id, result.version);
        remember(owner, key, id, "save", hash);
        signal(owner, cursor);
        return result.note;
    }

    @Transactional
    public Change delete(UUID owner, UUID id, UUID key, long base) {
        NoteValidation.counter(base);
        lockOwner(owner);
        var existing = row(owner, id, true);
        var hash = fingerprint(id, "delete", base, null);
        if (replayed(owner, key, id, "delete", hash, existing)) return existing.change();
        visible(existing);
        checkVersion(base, existing);
        forget(owner, id);
        long cursor = next(owner);
        db.update("""
                UPDATE notes SET version=version+1,cursor=?,text='',title=NULL,tags='{}',category=NULL,
                    private_note=false,archived=false,favorite=false,tasks='[]',summary=NULL,search_terms='{}',failure=NULL,
                    status='PRIVATE',created_at=now(),updated_at=now(),deleted=true WHERE owner_id=? AND id=?
                """, cursor, owner, id);
        db.update("UPDATE note_requests SET fingerprint=NULL WHERE owner_id=? AND note_id=?", owner, id);
        // Tasks outlive their source note; invalidate the optional link and its version.
        db.update("UPDATE tasks SET version=version+1,note_id=NULL,updated_at=now() WHERE owner_id=? AND note_id=? AND NOT deleted", owner, id);
        remember(owner, key, id, "delete", hash);
        signal(owner, cursor);
        return row(owner, id, false).change();
    }

    @Transactional
    public Note retry(UUID owner, UUID id, UUID key, long base) {
        NoteValidation.counter(base);
        lockOwner(owner);
        var existing = row(owner, id, true);
        var hash = fingerprint(id, "retry", base, null);
        if (replayed(owner, key, id, "retry", hash, existing)) return visible(existing);
        var note = visible(existing);
        checkVersion(base, existing);
        if (note.status() != Processing.FAILED || note.privateNote()) throw ApiFailure.conflict(note);
        enqueue(owner, id, existing.version);
        remember(owner, key, id, "retry", hash);
        status(owner, id, Processing.PENDING, null);
        return row(owner, id, false).note;
    }

    void lockOwner(UUID owner) {
        if (db.query("SELECT id FROM brain_users WHERE id=? FOR UPDATE", (rs, i) -> rs.getObject(1), owner).isEmpty()) {
            throw ApiFailure.unauthorized();
        }
    }

    Row row(UUID owner, UUID id, boolean lock) {
        return db.query("SELECT * FROM notes" + ACTIVE_FILTER + (lock ? " FOR UPDATE" : ""),
                this::read, owner, id).stream().findFirst().orElse(null);
    }

    void status(UUID owner, UUID id, Processing status, String failure) {
        long cursor = next(owner);
        db.update("UPDATE notes SET cursor=?,status=?,failure=? WHERE owner_id=? AND id=?",
                cursor, status.name(), failure, owner, id);
        signal(owner, cursor);
    }

    void enriched(UUID owner, Note note, Knowledge.Enrichment enrichment) {
        var title = note.title();
        var category = note.category();
        var tags = note.tags();
        var tasks = note.tasks();
        if (enrichment != null) {
            if ((title == null || title.isBlank()) && NoteValidation.storable(enrichment.title(), 500)) title = enrichment.title();
            if ((category == null || category.isBlank()) && NoteValidation.storable(enrichment.category(), 200)) category = enrichment.category();
            if (tags.isEmpty() && NoteValidation.tags(enrichment.tags())) tags = enrichment.tags();
            if (tasks.isEmpty() && NoteValidation.tasks(enrichment.tasks())) tasks = enrichment.tasks();
        }
        var summary = enrichment != null && NoteValidation.storable(enrichment.summary(), 20_000) ? enrichment.summary() : null;
        var searchTerms = validHints(enrichment == null ? null : enrichment.searchTerms(), 12);
        var contextTerms = validHints(enrichment == null ? null : enrichment.contextTerms(), 4);
        long cursor = next(owner);
        var usedTags = tags;
        var usedTasks = tasks;
        var usedTitle = title;
        var usedCategory = category;
        db.update(con -> {
            var ps = con.prepareStatement("""
                    UPDATE notes SET cursor=?,title=?,category=?,tags=?,tasks=?::jsonb,summary=?,search_terms=?,context_terms=?,status='READY',failure=NULL
                    WHERE owner_id=? AND id=?
                    """);
            ps.setLong(1, cursor);
            ps.setString(2, usedTitle);
            ps.setString(3, usedCategory);
            ps.setArray(4, con.createArrayOf("text", usedTags.toArray()));
            ps.setString(5, encode(usedTasks));
            ps.setString(6, summary);
            ps.setArray(7, con.createArrayOf("text", searchTerms.toArray()));
            ps.setArray(8, con.createArrayOf("text", contextTerms.toArray()));
            ps.setObject(9, owner);
            ps.setObject(10, note.id());
            return ps;
        });
        signal(owner, cursor);
    }

    private static List<String> validHints(List<String> terms, int limit) {
        return terms != null && terms.size() <= limit && terms.stream().allMatch(t ->
                t != null && !t.isBlank() && NoteValidation.storable(t, 120)) ? terms : List.of();
    }

    private void writeFields(PreparedStatement ps, int pos, NoteWrite body, Processing status) throws SQLException {
        ps.setString(pos++, body.text());
        ps.setString(pos++, body.title());
        ps.setArray(pos++, ps.getConnection().createArrayOf("text", body.tags().toArray()));
        ps.setString(pos++, body.category());
        ps.setBoolean(pos++, body.privateNote());
        ps.setBoolean(pos++, body.archived());
        ps.setBoolean(pos++, body.favorite());
        ps.setString(pos++, encode(body.tasks()));
        ps.setString(pos, status.name());
    }

    private Row read(ResultSet rs, int index) throws SQLException {
        long cursor = rs.getLong("cursor"), version = rs.getLong("version");
        var id = rs.getObject("id", UUID.class);
        if (rs.getBoolean("deleted")) return new Row(cursor, id, version, null);
        Array array = rs.getArray("tags");
        List<String> tags;
        try { tags = List.of((String[]) array.getArray()); }
        finally { array.free(); }
        try {
            return new Row(cursor, id, version, new Note(id, version, rs.getTimestamp("created_at").toInstant(),
                    rs.getTimestamp("updated_at").toInstant(), rs.getString("text"), rs.getString("title"), tags,
                    rs.getString("category"), rs.getBoolean("favorite"), rs.getBoolean("archived"),
                    rs.getBoolean("private_note"), json.readValue(rs.getString("tasks"), TASKS), rs.getString("summary"),
                    Processing.valueOf(rs.getString("status")), rs.getString("failure")));
        } catch (JsonProcessingException e) { throw new IllegalStateException("Invalid persisted tasks", e); }
    }

    private long next(UUID owner) {
        return db.queryForObject("UPDATE brain_users SET cursor=cursor+1 WHERE id=? RETURNING cursor", Long.class, owner);
    }

    private void forget(UUID owner, UUID id) {
        var ai = knowledge.getIfAvailable();
        if (ai != null) ai.forget(owner, id);
        db.update("DELETE FROM note_jobs WHERE owner_id=? AND note_id=?", owner, id);
        // Keep only a stale receipt so a pending draft cannot retain or later write derived text.
        db.update("""
                UPDATE agent_proposals SET state='STALE',payload=NULL
                WHERE owner_id=? AND state='PENDING' AND jsonb_exists(payload->'notes', ?)
                """, owner, id.toString());
        events.publishEvent(new AgentSources.Changed(owner, id, false));
    }

    private void enqueue(UUID owner, UUID id, long version) {
        db.update("INSERT INTO note_jobs(owner_id,note_id,version) VALUES(?,?,?)", owner, id, version);
    }

    private boolean replayed(UUID owner, UUID key, UUID id, String op, byte[] hash, Row existing) {
        var previous = db.query("SELECT note_id,operation,fingerprint FROM note_requests WHERE owner_id=? AND request_id=?",
                (rs, i) -> new Request(rs.getObject(1, UUID.class), rs.getString(2), rs.getBytes(3)), owner, key)
                .stream().findFirst().orElse(null);
        if (previous == null) return false;
        if (!previous.note.equals(id) || !previous.operation.equals(op)
                || (previous.fingerprint != null && !MessageDigest.isEqual(previous.fingerprint, hash))) {
            throw ApiFailure.conflict(existing == null ? null : existing.note);
        }
        if (previous.fingerprint == null) throw ApiFailure.missing();
        return true;
    }

    private void remember(UUID owner, UUID key, UUID id, String op, byte[] hash) {
        db.update("INSERT INTO note_requests(owner_id,request_id,note_id,operation,fingerprint) VALUES(?,?,?,?,?)",
                owner, key, id, op, hash);
    }

    private byte[] fingerprint(UUID id, String op, long base, NoteWrite body) {
        return Credentials.hash(encode(new Fingerprint(id, op, base, body)));
    }

    private String encode(Object data) {
        try { return json.writeValueAsString(data); }
        catch (JsonProcessingException e) { throw new IllegalStateException("Cannot encode data", e); }
    }

    private void signal(UUID owner, long cursor) { events.publishEvent(new Updated(owner, cursor)); }

    private static Note visible(Row row) {
        if (row == null || row.deleted()) throw ApiFailure.missing();
        return row.note;
    }

    private static void checkVersion(long base, Row row) {
        if (!NoteRules.matchesVersion(base, row == null ? 0 : row.version)) {
            throw ApiFailure.conflict(row == null ? null : row.note);
        }
    }
}
