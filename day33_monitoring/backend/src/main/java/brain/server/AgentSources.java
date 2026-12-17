package brain.server;

import brain.api.Filters;
import brain.api.Note;
import java.util.Map;
import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.support.SqlArrayValue;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/** Versions of the workspace records actually exposed to one conversation. */
@Service
class AgentSources {
    record Changed(UUID owner, UUID id, boolean task) {}

    record Versions(Map<UUID, Long> notes, Map<UUID, Long> tasks) {
        static Versions empty() { return new Versions(Map.of(), Map.of()); }
    }

    private final JdbcTemplate db;
    private final NoteStore notes;

    AgentSources(JdbcTemplate db, NoteStore notes) {
        this.db = db;
        this.notes = notes;
    }

    @Transactional(readOnly = true, timeout = 3)
    public Note publicNote(UUID owner, UUID id) {
        var row = notes.row(owner, id, false);
        if (row == null || row.deleted() || row.note().privateNote()) return null;
        return row.note();
    }

    static boolean matches(Note note, Filters filters) {
        if (note.archived() != (filters != null && Boolean.TRUE.equals(filters.archived()))) return false;
        return filters == null ||
                (filters.category() == null || filters.category().equals(note.category()))
                && (filters.favorite() == null || filters.favorite().equals(note.favorite()))
                && (filters.tags() == null || filters.tags().isEmpty() || filters.tags().stream().anyMatch(note.tags()::contains))
                && (filters.from() == null || !note.createdAt().isBefore(filters.from()))
                && (filters.to() == null || note.createdAt().isBefore(filters.to()));
    }

    @Transactional(readOnly = true, timeout = 3)
    public boolean current(UUID owner, Versions versions) {
        return current(owner, versions.notes(), """
                JOIN notes n ON n.id=source.id AND n.version=source.version
                WHERE n.owner_id=? AND NOT n.deleted AND NOT n.private_note
                """) && current(owner, versions.tasks(), """
                JOIN tasks t ON t.id=source.id AND t.version=source.version
                WHERE t.owner_id=? AND NOT t.deleted AND (t.note_id IS NULL OR EXISTS (
                    SELECT 1 FROM notes n WHERE n.owner_id=t.owner_id AND n.id=t.note_id
                    AND NOT n.deleted AND NOT n.private_note))
                """);
    }

    private boolean current(UUID owner, Map<UUID, Long> versions, String eligibility) {
        if (versions.isEmpty()) return true;
        var ids = versions.keySet().toArray();
        var revisions = versions.keySet().stream().map(versions::get).toArray();
        var count = db.queryForObject("SELECT count(*) FROM unnest(?::uuid[],?::bigint[]) AS source(id,version) " + eligibility,
                Long.class, new SqlArrayValue("uuid", ids), new SqlArrayValue("bigint", revisions), owner);
        return count != null && count == versions.size();
    }
}
