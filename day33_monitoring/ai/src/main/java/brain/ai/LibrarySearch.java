package brain.ai;

import brain.HybridSearch;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.support.SqlArrayValue;

final class LibrarySearch implements HybridSearch {
    private final JdbcTemplate db;
    private final Embeddings embeddings;

    LibrarySearch(JdbcTemplate db, Embeddings embeddings) {
        this.db = db;
        this.embeddings = embeddings;
    }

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
            var vector = embeddings.embed("passage: " + passage);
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
                       plainto_tsquery('simple',?) || plainto_tsquery('russian',?) || plainto_tsquery('english',?) AS words
            ), candidates AS (
            """;
    private static final String TASKS = """
            SELECT t.id, strpos(lower(t.title),i.needle)>0 AS in_title,
                   strpos(lower(coalesce(t.description,'')),i.needle)>0 AS in_body,
                   s.lexemes @@ i.words AS lexical,
                   (SELECT max(1 - (v <=> i.embedding)) FROM unnest(s.embeddings) AS vectors(v)) AS cosine
            FROM brain_searchable_tasks t JOIN brain_task_search s
              ON (t.owner_id,t.id,t.version)=(s.owner_id,s.task_id,s.version)
            JOIN input i ON i.owner_id=t.owner_id WHERE
            """;
    private static final String NOTES = """
            SELECT n.id, strpos(lower(coalesce(n.title,'')),i.needle)>0 AS in_title,
                   strpos(lower(n.text),i.needle)>0 AS in_body,
                   coalesce(c.lexical,false) OR brain_task_words(coalesce(n.title,''),null) @@ i.words AS lexical,
                   c.cosine
            FROM notes n JOIN input i ON i.owner_id=n.owner_id
            CROSS JOIN LATERAL (
                SELECT bool_or(b.lexemes @@ i.words) AS lexical, max(1 - (b.embedding <=> i.embedding)) AS cosine
                FROM brain_chunks b WHERE (b.owner_id,b.note_id,b.version)=(n.owner_id,n.id,n.version)
            ) c WHERE NOT n.deleted AND NOT n.private_note AND
            """;
    // E5 has a high background cosine (~0.8). Reject weak vector-only matches and
    // spread the remaining narrow range before mixing it with the three binary signals.
    private static final String RANK = """
            ), scored AS (
                SELECT *, CASE WHEN cosine BETWEEN 0.85 AND 1.0 THEN least(1.0,(cosine-0.8)*7) ELSE 0 END AS semantic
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
        var q = request.query().strip();
        String vector;
        // Disambiguate broad one-word topics for E5 only. Keep literal and FTS inputs intact.
        String topic = switch (q.toLowerCase(java.util.Locale.ROOT)) {
            case "деньги", "финансы" -> "Деньги, финансы и расходы";
            case "здоровье" -> "здоровье, врач и лечение";
            case "ремонт" -> "ремонт, строительство и отделка";
            default -> q;
        };
        try { vector = KnowledgeStore.vector(embeddings.embed("query: " + topic)); }
        catch (RuntimeException unavailable) { vector = null; }
        return db.query(INPUT + selection + RANK, (rs, row) -> new Match(rs.getObject(1, UUID.class),
                rs.getDouble(2), rs.getBoolean(3)), owner, q, request.today(), vector, q, q, q);
    }
}
