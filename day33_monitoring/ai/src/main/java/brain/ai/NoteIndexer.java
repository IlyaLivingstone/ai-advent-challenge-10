package brain.ai;

import java.util.ArrayList;
import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.support.TransactionTemplate;

/** Local backfill and metadata refresh. No provider, sync event or change to note status. */
record NoteIndexer(JdbcTemplate db, Embeddings embeddings, TransactionTemplate tx) {
    private record Job(UUID owner, UUID id, long version, long generation, String metadata, String missingText) {}

    void next() {
        var jobs = db.query("""
                WITH pending AS (
                    SELECT s.owner_id,s.note_id,s.generation,brain_metadata(n) AS metadata,
                      CASE WHEN NOT EXISTS (SELECT FROM brain_chunks b WHERE
                        (b.owner_id,b.note_id,b.version)=(s.owner_id,s.note_id,s.version))
                      OR EXISTS (SELECT FROM brain_chunks b WHERE
                        (b.owner_id,b.note_id,b.version)=(s.owner_id,s.note_id,s.version) AND b.embedding IS NULL)
                      THEN n.text END AS missing
                    FROM brain_note_search s JOIN notes n ON (n.owner_id,n.id,n.version)=(s.owner_id,s.note_id,s.version)
                    WHERE s.retry_at<=now() AND NOT n.deleted AND NOT n.private_note AND n.status<>'PENDING'
                    ORDER BY s.retry_at,s.generation LIMIT 1 FOR UPDATE OF s SKIP LOCKED
                )
                UPDATE brain_note_search s SET retry_at=now()+interval '10 minutes' FROM pending p
                WHERE (s.owner_id,s.note_id,s.generation)=(p.owner_id,p.note_id,p.generation)
                RETURNING s.owner_id,s.note_id,s.version,s.generation,p.metadata,p.missing
                """, (rs, i) -> new Job(rs.getObject(1,UUID.class),rs.getObject(2,UUID.class),rs.getLong(3),
                        rs.getLong(4),rs.getString(5),rs.getString(6)));
        if (jobs.isEmpty()) return;
        var job = jobs.getFirst();
        var metadata = job.metadata().isBlank() ? null : embeddings.embed(job.metadata());
        if (!job.metadata().isBlank() && metadata == null) return;
        var chunks = new ArrayList<KnowledgeStore.Chunk>();
        if (job.missingText() != null) {
            for (var passage : SecondBrainKnowledge.split(job.missingText())) {
                var v = embeddings.embed(passage);
                if (v == null) return;
                chunks.add(new KnowledgeStore.Chunk(passage, v));
            }
        }
        // Metadata may change without a version bump (enrichment); check both under the note lock.
        tx.executeWithoutResult(status -> {
            if (db.query("""
                    SELECT 1 FROM notes WHERE owner_id=? AND id=? AND version=? AND NOT deleted AND NOT private_note FOR UPDATE
                    """, (rs,i) -> true,job.owner(),job.id(),job.version()).isEmpty()) return;
            if (db.update("""
                    UPDATE brain_note_search SET embedding=?::vector,retry_at=NULL
                    WHERE owner_id=? AND note_id=? AND version=? AND generation=?
                    """,KnowledgeStore.vector(metadata),job.owner(),job.id(),job.version(),job.generation()) == 0) return;
            if (!chunks.isEmpty()) new KnowledgeStore(db).replaceIndex(job.owner(),job.id(),job.version(),chunks);
        });
    }
}
