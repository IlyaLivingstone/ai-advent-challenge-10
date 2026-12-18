package brain.ai;

import brain.HybridSearch;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.support.SqlArrayValue;
import org.springframework.transaction.support.TransactionTemplate;

final class LibrarySearch implements HybridSearch {
    private final JdbcTemplate db;
    private final Embeddings embeddings;

    private final NoteIndexer notes;

    LibrarySearch(JdbcTemplate db, Embeddings embeddings, TransactionTemplate tx) {
        this.db = db;
        this.embeddings = embeddings;
        this.notes = new NoteIndexer(db, embeddings, tx);
    }

    @Override public void indexNextNote() { notes.next(); }

    private record Pending(UUID owner, UUID task, long version, String text) {}

    @Override public void indexNextTask() {
        // Claim one task across replicas. No lock or transaction is held during local inference.
        var jobs = db.query("""
                WITH pending AS (
                    SELECT s.owner_id, s.task_id, s.version, t.title, t.description
                    FROM brain_task_search s JOIN brain_searchable_tasks t
                      ON (t.owner_id,t.id,t.version)=(s.owner_id,s.task_id,s.version)
                    WHERE s.retry_at <= now() ORDER BY s.retry_at,s.task_id LIMIT 1 FOR UPDATE OF s SKIP LOCKED
                )
                UPDATE brain_task_search s SET retry_at=now()+interval '10 minutes'
                FROM pending p WHERE (p.owner_id,p.task_id)=(s.owner_id,s.task_id)
                RETURNING p.owner_id,p.task_id,p.version,concat_ws(E'\\n',p.title,p.description)
                """, (rs, row) -> new Pending(rs.getObject(1, UUID.class), rs.getObject(2, UUID.class),
                rs.getLong(3), rs.getString(4)));
        if (jobs.isEmpty()) return;
        var job = jobs.getFirst();
        var vectors = new ArrayList<String>();
        for (String passage : SecondBrainKnowledge.split(job.text())) {
            var vector = embeddings.embed(passage);
            if (vector == null) return; // Local model disabled: FTS remains usable, retry later.
            vectors.add(KnowledgeStore.vector(vector));
        }
        db.update("""
                UPDATE brain_task_search SET embeddings=?::text[]::vector[],retry_at=NULL
                WHERE owner_id=? AND task_id=? AND version=?
                """, new SqlArrayValue("text", vectors.toArray()), job.owner(), job.task(), job.version());
    }

    private static final String INPUT = """
            WITH input AS (
                SELECT ?::uuid AS owner_id, lower(?::text) AS needle, ?::date AS today, ?::vector AS embedding,
                       CASE WHEN strpos(q,'mos.ru')>0 THEN brain_query_words(q,false)
                           || plainto_tsquery('simple',replace(q,'mos.ru','мосру'))
                           || plainto_tsquery('simple',replace(q,'mos.ru','mosru'))
                           WHEN lower(q)='садик' THEN brain_query_words(q,false) || brain_query_words('детский сад',false)
                           ELSE brain_query_words(q,false) END AS words, ?::text AS exact_hint
                FROM (VALUES (?::text)) AS query(q)
            ), candidates AS (
            """;
    private static final String TASKS = """
            SELECT t.id, strpos(lower(t.title),i.needle)>0 AS in_title,
                   strpos(lower(coalesce(t.description,'')),i.needle)>0 AS in_body,
                   (s.lexemes @@ i.words OR coalesce(parent.lexical,false) OR coalesce(ns.lexemes @@ i.words,false)
                       OR EXISTS (SELECT FROM unnest(n.tags) AS tags(tag) WHERE lower(trim(tag))=i.needle)) AS lexical,
                   CASE WHEN parent.sim IS NULL THEN own.sim
                        ELSE 0.75*own.sim + 0.25*parent.sim END AS cosine
            FROM brain_searchable_tasks t JOIN brain_task_search s
              ON (t.owner_id,t.id,t.version)=(s.owner_id,s.task_id,s.version)
            JOIN input i ON i.owner_id=t.owner_id
            LEFT JOIN notes n ON (n.owner_id,n.id)=(t.owner_id,t.note_id)
              AND NOT n.deleted AND NOT n.private_note AND NOT n.archived
            LEFT JOIN brain_note_search ns ON (ns.owner_id,ns.note_id,ns.version)=(n.owner_id,n.id,n.version)
            CROSS JOIN LATERAL (SELECT max(1 - (v <=> i.embedding)) AS sim
                                FROM unnest(s.embeddings) AS vectors(v)) own
            LEFT JOIN LATERAL (
                SELECT max(brain_similarity(p.embedding,p.metadata_embedding,i.embedding)) AS sim,
                       bool_or(p.lexemes @@ i.words) AS lexical
                FROM brain_search_passages p
                WHERE (p.owner_id,p.note_id,p.version)=(n.owner_id,n.id,n.version)
            ) parent ON true WHERE
            """;
    private static final String NOTES = """
            SELECT n.id, strpos(lower(coalesce(n.title,'')),i.needle)>0 AS in_title,
                   strpos(lower(n.text),i.needle)>0 AS in_body,
                   coalesce(c.lexical,false) OR coalesce(s.lexemes @@ i.words,false)
                       OR (n.status='READY' AND i.exact_hint=ANY(n.context_terms))
                       OR EXISTS (SELECT FROM brain_searchable_tasks t JOIN brain_task_search ts
                           ON (ts.owner_id,ts.task_id,ts.version)=(t.owner_id,t.id,t.version)
                           WHERE (t.owner_id,t.note_id)=(n.owner_id,n.id) AND ts.lexemes @@ i.words) AS lexical,
                   c.cosine
            FROM notes n JOIN input i ON i.owner_id=n.owner_id
            LEFT JOIN brain_note_search s ON (s.owner_id,s.note_id,s.version)=(n.owner_id,n.id,n.version)
            CROSS JOIN LATERAL (
                SELECT bool_or(b.lexemes @@ i.words) AS lexical,
                       max(brain_similarity(b.embedding,b.metadata_embedding,i.embedding)) AS cosine
                FROM brain_search_passages b WHERE (b.owner_id,b.note_id,b.version)=(n.owner_id,n.id,n.version)
            ) c WHERE NOT n.deleted AND NOT n.private_note AND
            """;
    private static final String RANK = """
            ), scored AS (
                SELECT *, CASE WHEN cosine BETWEEN ? AND 1.000001 THEN least(1.0,cosine) ELSE 0 END AS semantic
                FROM candidates
            )
            SELECT id,semantic,lexical FROM scored WHERE semantic>0 OR lexical OR in_title OR in_body
            ORDER BY (60*semantic + 20*in_title::int + 15*lexical::int + 5*in_body::int) DESC,id LIMIT 100
            """;

    @Override public List<Match> search(UUID owner, Query request) {
        String selection = switch (request.scope() + ":" + request.filter()) {
            case "tasks:active" -> TASKS + "NOT t.done";
            case "tasks:done" -> TASKS + "t.done";
            case "tasks:today" -> TASKS + "NOT t.done AND t.due_date=i.today";
            case "tasks:late" -> TASKS + "NOT t.done AND t.due_date<i.today";
            case "notes:all" -> NOTES + "NOT n.archived";
            case "notes:favorite" -> NOTES + "NOT n.archived AND n.favorite";
            case "notes:archived" -> NOTES + "n.archived";
            default -> throw new IllegalArgumentException("Unsupported library filter");
        };
        var q = SearchQuery.normalize(request.query());
        String vector = KnowledgeStore.vector(SearchQuery.embed(embeddings, q));
        return db.query(INPUT + selection + RANK, (rs, row) -> new Match(rs.getObject(1, UUID.class),
                rs.getDouble(2), rs.getBoolean(3)), owner, request.query().strip(), request.today(), vector,
                q.toLowerCase(java.util.Locale.ROOT), q, SearchQuery.MIN_SIMILARITY);
    }
}
