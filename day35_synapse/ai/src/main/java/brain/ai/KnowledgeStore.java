package brain.ai;

import brain.api.ChatMessage;
import brain.api.Citation;
import brain.api.Filters;
import brain.api.Note;
import java.sql.Timestamp;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.support.SqlArrayValue;

final class KnowledgeStore {
    // Document-to-document similarity is deliberately stricter than query retrieval.
    static final double RELATED_MIN_COSINE = 0.55;
    record Passage(UUID id, long version, String title, String text, double rank, Integer ordinal) {
        Passage(UUID id, long version, String title, String text, double rank) {
            this(id, version, title, text, rank, null);
        }
    }
    record Chunk(String text, float[] vector) {}
    private final JdbcTemplate db;

    KnowledgeStore(JdbcTemplate db) { this.db = db; }

    boolean active(UUID owner, Note note, boolean write) {
        return !db.query("""
                SELECT id FROM notes WHERE owner_id=? AND id=? AND version=? AND NOT private_note AND NOT deleted
                """ + (write ? " FOR UPDATE" : " FOR SHARE"), (rs, row) -> rs.getObject(1, UUID.class),
                owner, note.id(), note.version()).isEmpty();
    }

    void replaceIndex(UUID owner, Note note, List<Chunk> chunks) {
        replaceIndex(owner, note.id(), note.version(), chunks);
    }

    void replaceIndex(UUID owner, UUID id, long version, List<Chunk> chunks) {
        db.update("DELETE FROM brain_chunks WHERE owner_id=? AND note_id=?", owner, id);
        var batch = new ArrayList<Object[]>(chunks.size());
        for (int i = 0; i < chunks.size(); i++) {
            var chunk = chunks.get(i);
            batch.add(new Object[]{owner, id, version, i, chunk.text(), vector(chunk.vector())});
        }
        db.batchUpdate("""
                INSERT INTO brain_chunks (owner_id, note_id, version, ordinal, passage, embedding)
                VALUES (?, ?, ?, ?, ?, ?::vector)
                """, batch);
    }

    void forget(UUID owner, UUID id) {
        db.update("DELETE FROM brain_chunks WHERE owner_id=? AND note_id=?", owner, id);
        db.update("""
                DELETE FROM brain_threads t USING brain_thread_notes n
                WHERE n.owner_id=? AND n.note_id=? AND (t.owner_id,t.thread_id)=(n.owner_id,n.thread_id)
                """, owner, id);
    }

    List<Passage> related(UUID owner, UUID id) {
        // Exact scan: O(seed vectors × eligible owner vectors × dimensions). Only qualifying
        // pairs are materialized and shared by the two coverage calculations.
        // A best pair lets short notes qualify; averaging best matches in both directions
        // (including unmatched vectors as zero) rewards broad overlap rather than repeated hits.
        return db.query("""
                WITH input AS (
                    SELECT ?::uuid AS owner_id, ?::uuid AS seed_id, ?::float8 AS min_cosine
                ), seed AS MATERIALIZED (
                    SELECT c.ordinal, c.embedding FROM brain_chunks c
                    JOIN notes n ON (n.owner_id,n.id,n.version)=(c.owner_id,c.note_id,c.version)
                    JOIN input i ON (i.owner_id,i.seed_id)=(n.owner_id,n.id)
                    WHERE NOT n.private_note AND NOT n.deleted AND NOT n.archived
                      AND c.embedding IS NOT NULL AND vector_norm(c.embedding)>0
                ), candidates AS (
                    SELECT c.note_id, c.ordinal, c.embedding, count(*) OVER (PARTITION BY c.note_id) AS size
                    FROM brain_chunks c
                    JOIN notes n ON (n.owner_id,n.id,n.version)=(c.owner_id,c.note_id,c.version)
                    JOIN input i ON i.owner_id=n.owner_id AND i.seed_id<>n.id
                    WHERE NOT n.private_note AND NOT n.deleted AND NOT n.archived
                      AND c.embedding IS NOT NULL AND vector_norm(c.embedding)>0
                      AND EXISTS (SELECT FROM seed)
                ), matches AS MATERIALIZED (
                    SELECT c.note_id, s.ordinal AS seed_ordinal, c.ordinal, c.size,
                           1 - (c.embedding <=> s.embedding) AS similarity
                    FROM seed s CROSS JOIN candidates c CROSS JOIN input i
                    WHERE 1 - (c.embedding <=> s.embedding) >= i.min_cosine
                ), seed_coverage AS (
                    SELECT note_id, sum(quality ORDER BY quality) / (SELECT count(*) FROM seed) AS coverage
                    FROM (
                        SELECT note_id, seed_ordinal, max(similarity) AS quality
                        FROM matches GROUP BY note_id, seed_ordinal
                    ) best GROUP BY note_id
                ), candidate_coverage AS (
                    SELECT note_id, sum(quality ORDER BY quality) / max(size) AS coverage, max(quality) AS peak,
                           (array_agg(ordinal ORDER BY quality DESC, ordinal))[1] AS ordinal
                    FROM (
                        SELECT note_id, ordinal, max(size) AS size, max(similarity) AS quality
                        FROM matches GROUP BY note_id, ordinal
                    ) best GROUP BY note_id
                ), ranked AS (
                    SELECT c.note_id, c.ordinal, 0.50 * c.peak + 0.25 * s.coverage + 0.25 * c.coverage AS score
                    FROM candidate_coverage c JOIN seed_coverage s USING (note_id)
                    ORDER BY score DESC, c.note_id LIMIT 5
                )
                SELECT n.id, n.version, COALESCE(NULLIF(n.title,''), left(c.passage, 80)), c.passage, r.score
                FROM ranked r JOIN input i ON true
                JOIN notes n ON (n.owner_id,n.id)=(i.owner_id,r.note_id)
                JOIN brain_chunks c ON (c.owner_id,c.note_id,c.version,c.ordinal)=(n.owner_id,n.id,n.version,r.ordinal)
                ORDER BY r.score DESC, n.id
                """, (rs, row) -> new Passage(rs.getObject(1, UUID.class), rs.getLong(2), rs.getString(3),
                rs.getString(4), rs.getDouble(5)), owner, id, RELATED_MIN_COSINE);
    }

    List<Passage> retrieve(UUID owner, String query, float[] vector, Filters filters, UUID exclude,
                           int limit, Double maxDistance) {
        if (query.isBlank() && vector == null) return List.of();
        var sql = new StringBuilder("""
                WITH input AS (
                    SELECT brain_query_words(?,true) AS words,
                           ?::vector AS embedding, ?::double precision AS max_distance
                ), valid AS (
                    SELECT c.note_id, c.version, c.ordinal, c.passage, c.embedding,c.metadata_embedding,
                           c.lexemes,c.metadata_words,
                           COALESCE(NULLIF(n.title,''), left(c.passage, 80)) AS title
                    FROM brain_search_passages c
                    JOIN notes n ON (n.owner_id,n.id,n.version)=(c.owner_id,c.note_id,c.version)
                    WHERE n.owner_id=? AND NOT n.private_note AND NOT n.deleted AND n.archived=?
                """);
        var args = new ArrayList<Object>();
        args.add(query); args.add(vector(vector)); args.add(maxDistance);
        args.add(owner); args.add(filters != null && Boolean.TRUE.equals(filters.archived()));
        if (filters != null) {
            if (filters.tags() != null && !filters.tags().isEmpty()) {
                sql.append(" AND n.tags && ?::text[]");
                args.add(new SqlArrayValue("text", filters.tags().toArray()));
            }
            if (filters.category() != null) { sql.append(" AND n.category=?"); args.add(filters.category()); }
            if (filters.favorite() != null) { sql.append(" AND n.favorite=?"); args.add(filters.favorite()); }
            if (filters.from() != null) { sql.append(" AND n.created_at>=?"); args.add(Timestamp.from(filters.from())); }
            if (filters.to() != null) { sql.append(" AND n.created_at<?"); args.add(Timestamp.from(filters.to())); }
        }
        if (exclude != null) { sql.append(" AND n.id<>?"); args.add(exclude); }
        // Rank each note by its best chunk per channel. Exact, owner-scoped cosine retrieval via pgvector.
        sql.append("""
                ), lexical_best AS (
                    SELECT DISTINCT ON (v.note_id) v.note_id, v.ordinal,
                           ts_rank_cd(v.lexemes, i.words) + 0.25*coalesce(ts_rank_cd(v.metadata_words,i.words),0) AS quality
                    FROM valid v CROSS JOIN input i
                    WHERE numnode(i.words)>0 AND (v.lexemes @@ i.words OR v.metadata_words @@ i.words)
                    ORDER BY v.note_id, quality DESC, v.embedding <=> i.embedding, v.ordinal
                ), semantic_best AS (
                    SELECT DISTINCT ON (v.note_id) v.note_id, v.ordinal,
                           1-brain_similarity(v.embedding,v.metadata_embedding,i.embedding) AS distance
                    FROM valid v CROSS JOIN input i
                    WHERE (v.embedding IS NOT NULL OR v.metadata_embedding IS NOT NULL) AND i.embedding IS NOT NULL
                      AND (i.max_distance IS NULL OR 1-brain_similarity(v.embedding,v.metadata_embedding,i.embedding)<=i.max_distance)
                    ORDER BY v.note_id, distance, v.embedding <=> i.embedding, v.ordinal
                ), channels AS (
                    SELECT note_id, ordinal, 1.0 / (60 + row_number() OVER (ORDER BY quality DESC, note_id)) AS score
                    FROM lexical_best ORDER BY quality DESC, note_id LIMIT 80
                ), semantic AS (
                    SELECT note_id, ordinal, 1.0 / (60 + row_number() OVER (ORDER BY distance, note_id)) AS score
                    FROM semantic_best ORDER BY distance, note_id LIMIT 80
                ), scores AS (
                    SELECT note_id, sum(score)::float8 AS score, (array_agg(ordinal ORDER BY priority))[1] AS ordinal
                    FROM (SELECT *,1 AS priority FROM channels UNION ALL SELECT *,2 AS priority FROM semantic) both_channels GROUP BY note_id
                )
                SELECT v.note_id, v.version, v.title, v.passage, s.score, v.ordinal
                FROM scores s JOIN valid v ON v.note_id=s.note_id AND v.ordinal=s.ordinal
                ORDER BY s.score DESC, v.note_id LIMIT ?
                """);
        args.add(limit);
        return db.query(sql.toString(), (rs, row) -> new Passage(rs.getObject(1, UUID.class), rs.getLong(2),
                rs.getString(3), rs.getString(4), rs.getDouble(5), rs.getInt(6)), args.toArray());
    }

    List<Passage> lockSources(UUID owner, List<Passage> passages, Filters filters) {
        // Lock in ID order, shared with concurrent RAG reads but exclusive with note writes.
        var byId = new TreeMap<UUID, Passage>();
        for (var p : passages) byId.put(p.id(), p);
        boolean archived = filters != null && Boolean.TRUE.equals(filters.archived());
        for (var p : byId.values()) {
            if (db.query("""
                    SELECT id FROM notes WHERE owner_id=? AND id=? AND version=?
                      AND NOT private_note AND NOT deleted AND archived=? FOR SHARE
                    """, (rs, row) -> rs.getObject(1, UUID.class), owner, p.id(), p.version(), archived).isEmpty()) {
                return List.of();
            }
        }
        return passages;
    }

    List<ChatMessage> history(UUID owner, UUID thread) {
        return db.query("""
                SELECT question, answer, citations, created_at FROM (
                    SELECT t.id, question, answer, citations, t.created_at FROM brain_turns t
                    WHERE t.owner_id=? AND t.thread_id=? AND NOT EXISTS (
                        SELECT FROM brain_thread_notes d LEFT JOIN notes n
                          ON (n.owner_id,n.id,n.version)=(d.owner_id,d.note_id,d.version)
                        WHERE (d.owner_id,d.thread_id)=(t.owner_id,t.thread_id)
                          AND (n.id IS NULL OR n.private_note OR n.deleted)
                    ) ORDER BY t.id DESC LIMIT 100
                ) visible ORDER BY id
                """, (rs, row) -> {
            var citations = new ArrayList<Citation>();
            for (var item : AiAnswers.object(rs.getString(3)).path("items")) {
                citations.add(new Citation(UUID.fromString(item.path("id").asText()), item.path("version").asLong(),
                        item.path("title").asText(), item.path("quote").asText()));
            }
            var time = rs.getTimestamp(4).toInstant();
            return List.of(new ChatMessage(thread, "user", rs.getString(1), List.of(), time),
                    new ChatMessage(thread, "assistant", rs.getString(2), List.copyOf(citations), time));
        }, owner, thread).stream().flatMap(List::stream).toList();
    }

    void save(UUID owner, UUID thread, String question, String answer, List<Citation> citations,
              List<Passage> supplied) {
        db.update("INSERT INTO brain_threads (owner_id,thread_id) VALUES (?,?) ON CONFLICT DO NOTHING", owner, thread);
        for (var p : supplied) db.update("""
                INSERT INTO brain_thread_notes (owner_id,thread_id,note_id,version) VALUES (?,?,?,?)
                ON CONFLICT DO NOTHING
                """, owner, thread, p.id(), p.version());
        db.update("""
                INSERT INTO brain_turns (owner_id,thread_id,question,answer,citations) VALUES (?,?,?,?,?::jsonb)
                """, owner, thread, question, answer, AiAnswers.json(Map.of("items", citations)));
    }

    static String vector(float[] value) {
        if (value == null) return null;
        if (value.length != Embeddings.SIZE) throw new AiFailure("Неверная размерность индекса");
        return java.util.Arrays.toString(value);
    }
}
