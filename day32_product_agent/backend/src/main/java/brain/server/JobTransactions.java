package brain.server;

import brain.Knowledge;
import brain.NoteRules;
import brain.api.Note;
import brain.api.Processing;
import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

@Service
class JobTransactions {
    private static final String FAILURE = "Не удалось обработать заметку. Попробуйте ещё раз.";
    record Key(UUID owner, UUID id) {}
    record Lease(Key key, UUID token, Note note) {}
    private record Job(long version, int attempts) {}

    private final JdbcTemplate db;
    private final NoteStore notes;

    JobTransactions(JdbcTemplate db, NoteStore notes) { this.db = db; this.notes = notes; }

    // Lock order: owner -> note -> job. Candidate selection deliberately does not lock.
    @Transactional
    public Lease claim() {
        var candidate = db.query("SELECT owner_id,note_id FROM note_jobs WHERE available_at<=now() ORDER BY available_at,owner_id,note_id LIMIT 1",
                (rs, i) -> new Key(rs.getObject(1, UUID.class), rs.getObject(2, UUID.class))).stream().findFirst().orElse(null);
        if (candidate == null) return null;
        notes.lockOwner(candidate.owner);
        var row = notes.row(candidate.owner, candidate.id, true);
        var job = db.query("SELECT version,attempts FROM note_jobs WHERE owner_id=? AND note_id=? AND available_at<=now() FOR UPDATE",
                (rs, i) -> new Job(rs.getLong(1), rs.getInt(2)), candidate.owner, candidate.id)
                .stream().findFirst().orElse(null);
        if (job == null) return null;
        if (!eligible(row, job.version)) {
            remove(candidate);
            return null;
        }
        if (job.attempts >= 3) {
            notes.status(candidate.owner, candidate.id, Processing.FAILED, FAILURE);
            remove(candidate);
            return null;
        }
        UUID token = UUID.randomUUID();
        db.update("""
                UPDATE note_jobs SET run_token=?,available_at=now()+interval '5 minutes',attempts=attempts+1
                WHERE owner_id=? AND note_id=?
                """, token, candidate.owner, candidate.id);
        if (row.note().status() != Processing.PROCESSING) {
            notes.status(candidate.owner, candidate.id, Processing.PROCESSING, null);
        }
        return new Lease(candidate, token, row.note());
    }

    @Transactional
    public void finish(Lease lease, Knowledge.Enrichment enrichment, boolean succeeded) {
        var key = lease.key;
        notes.lockOwner(key.owner);
        var row = notes.row(key.owner, key.id, true);
        var valid = eligible(row, lease.note.version()) && !db.query("""
                SELECT 1 FROM note_jobs WHERE owner_id=? AND note_id=? AND version=? AND run_token=? FOR UPDATE
                """, (rs, i) -> rs.getInt(1), key.owner, key.id, lease.note.version(), lease.token).isEmpty();
        if (!valid) return;
        if (succeeded) notes.enriched(key.owner, row.note(), enrichment);
        else notes.status(key.owner, key.id, Processing.FAILED, FAILURE);
        remove(key);
    }

    private static boolean eligible(NoteStore.Row row, long version) {
        return row != null && !row.deleted() && row.version() == version && NoteRules.allowCloud(row.note().privateNote(), false);
    }

    private void remove(Key key) { db.update("DELETE FROM note_jobs WHERE owner_id=? AND note_id=?", key.owner, key.id); }
}
