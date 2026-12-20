package brain.server;

import brain.api.ChunkRef;
import brain.api.SynapseApi;
import brain.api.SynapseLink;
import brain.api.SynapseLinkKind;
import brain.api.SynapseMap;
import brain.api.SynapseNote;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.RestController;

@RestController
class SynapseController implements SynapseApi {
    private static final int NOTES = 48, CHUNKS = 192, SEMANTIC = 96;
    private static final double MIN_COSINE = 0.55;
    private final JdbcTemplate db;

    SynapseController(JdbcTemplate db) { this.db = db; }

    @Override @Transactional(readOnly = true, timeout = 3)
    public SynapseMap synapseMap() {
        // One statement/snapshot. Cap the selected chunks before computing any distances.
        // Round-robin by ordinal gives shorter notes space alongside long documents.
        return db.query("""
                WITH note_candidates AS MATERIALIZED (
                    SELECT n.owner_id, n.id, n.version, n.cursor,
                           left(n.title, 160) AS title, left(n.category, 80) AS category
                    FROM notes n WHERE n.owner_id=? AND NOT n.private_note AND NOT n.deleted AND NOT n.archived
                      AND EXISTS (SELECT 1 FROM brain_chunks c
                                  WHERE (c.owner_id,c.note_id,c.version)=(n.owner_id,n.id,n.version)
                                    AND c.ordinal>=0 AND c.passage ~ '[^[:space:]]')
                    ORDER BY n.cursor DESC LIMIT ?
                ), picked_notes AS MATERIALIZED (
                    SELECT * FROM note_candidates ORDER BY cursor DESC LIMIT ?
                ), chunk_candidates AS MATERIALIZED (
                    SELECT n.id, n.version, n.cursor, c.ordinal, c.embedding FROM picked_notes n
                    CROSS JOIN LATERAL (
                        SELECT ordinal, embedding FROM brain_chunks c
                        WHERE (c.owner_id,c.note_id,c.version)=(n.owner_id,n.id,n.version)
                          AND c.ordinal>=0 AND c.passage ~ '[^[:space:]]'
                        ORDER BY c.ordinal LIMIT ?
                    ) c ORDER BY c.ordinal, n.cursor DESC LIMIT ?
                ), picked_chunks AS MATERIALIZED (
                    SELECT * FROM chunk_candidates ORDER BY ordinal, cursor DESC LIMIT ?
                ), vectors AS MATERIALIZED (
                    SELECT id, version, embedding FROM picked_chunks
                    WHERE embedding IS NOT NULL AND vector_norm(embedding)>0
                ), nearest AS MATERIALIZED (
                    SELECT a.id, a.version, b.id AS other, b.version AS other_version,
                           max(1 - (a.embedding <=> b.embedding)) AS similarity
                    FROM vectors a JOIN vectors b ON a.id<b.id
                    GROUP BY a.id, a.version, b.id, b.version
                    HAVING max(1 - (a.embedding <=> b.embedding)) BETWEEN ? AND 1.0
                    ORDER BY similarity DESC, a.id, b.id LIMIT ?
                ), edges AS (
                    SELECT * FROM nearest ORDER BY similarity DESC, id, other LIMIT ?
                ), result AS (
                    SELECT 0 AS part, n.id, n.version, n.cursor, NULL::int AS ordinal,
                           n.title, n.category, NULL::uuid AS other, NULL::bigint AS other_version,
                           NULL::float8 AS similarity, NULL::boolean AS truncated FROM picked_notes n
                    WHERE EXISTS (SELECT FROM picked_chunks c WHERE c.id=n.id)
                    UNION ALL SELECT 1, id, version, cursor, ordinal, NULL, NULL, NULL, NULL, NULL, NULL FROM picked_chunks
                    UNION ALL SELECT 2, id, version, NULL, NULL, NULL, NULL, other, other_version, similarity, NULL FROM edges
                    UNION ALL SELECT 3, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL,
                                     (SELECT count(*) FROM note_candidates)>?
                                     OR (SELECT count(*) FROM chunk_candidates)>?
                                     OR (SELECT count(*) FROM nearest)>?
                )
                SELECT * FROM result ORDER BY part, similarity DESC, ordinal, cursor DESC, id, other
                """, rs -> {
            var notes = new ArrayList<SynapseNote>();
            var chunks = new ArrayList<ChunkRef>();
            var links = new ArrayList<SynapseLink>();
            boolean truncated = false;
            while (rs.next()) {
                var id = rs.getObject("id", UUID.class);
                long version = rs.getLong("version");
                switch (rs.getInt("part")) {
                    case 0 -> notes.add(new SynapseNote(id, version, label(rs.getString("title"), 160, "Без названия"),
                            label(rs.getString("category"), 80, null)));
                    case 1 -> {
                        var chunk = new ChunkRef(id, version, rs.getInt("ordinal"));
                        chunks.add(chunk);
                        links.add(new SynapseLink(noteKey(id, version), "chunk:" + id + ":" + version + ":" + chunk.ordinal(),
                                SynapseLinkKind.contains, null));
                    }
                    case 2 -> links.add(new SynapseLink(noteKey(id, version),
                            noteKey(rs.getObject("other", UUID.class), rs.getLong("other_version")),
                            SynapseLinkKind.semantic, Math.clamp(rs.getDouble("similarity"), 0.0, 1.0)));
                    case 3 -> truncated = rs.getBoolean("truncated");
                    default -> throw new IllegalStateException("Unknown Synapse row");
                }
            }
            return new SynapseMap(List.copyOf(notes), List.copyOf(chunks), List.copyOf(links), truncated);
        }, ApiSecurity.owner(), NOTES + 1, NOTES, CHUNKS + 1, CHUNKS + 1, CHUNKS,
                MIN_COSINE, SEMANTIC + 1, SEMANTIC, NOTES, CHUNKS, SEMANTIC);
    }

    private static String label(String value, int limit, String fallback) {
        if (value == null || value.isBlank()) return fallback;
        var shortValue = AgentTurnTools.clip(value, limit).strip();
        return shortValue.isEmpty() ? fallback : shortValue;
    }

    private static String noteKey(UUID id, long version) { return "note:" + id + ":" + version; }
}
