package brain.server;

import brain.api.*;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.time.Instant;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.event.TransactionPhase;
import org.springframework.transaction.event.TransactionalEventListener;

@Service
class ConversationStore {
    static final String INACTIVE = "Предложение больше недоступно. Запросите новое изменение.";
    private static final TypeReference<Map<UUID, Long>> VERSIONS = new TypeReference<>() {};
    private static final TypeReference<List<Citation>> CITATIONS = new TypeReference<>() {};
    private static final String CONTEXT_SQL = """
            SELECT question, reply, created_at, read_only, assistant_context, filters, note_versions, task_versions,
                   legacy_answer, legacy_citations, active
            FROM (
                SELECT c.question,c.reply,c.created_at,c.read_only,c.assistant_context,c.filters,
                       c.note_versions,c.task_versions,NULL::text AS legacy_answer,NULL::jsonb AS legacy_citations,
                       COALESCE(p.state='PENDING' AND p.expires_at>now(),false) AS active,
                       1 AS origin, c.id::text AS sort_id
                FROM visible_conversation_turns c
                LEFT JOIN agent_proposals p ON p.id=c.proposal_id AND p.owner_id=c.owner_id AND p.thread_id=c.thread_id
                WHERE c.owner_id=? AND c.thread_id=?
                UNION ALL
                SELECT t.question,NULL,t.created_at,true,NULL,NULL,COALESCE((
                    SELECT jsonb_object_agg(d.note_id,d.version) FROM brain_thread_notes d
                    WHERE d.owner_id=t.owner_id AND d.thread_id=t.thread_id
                ),'{}'::jsonb),'{}'::jsonb,t.answer,t.citations,false,0,lpad(t.id::text,20,'0')
                FROM visible_legacy_conversation_turns t WHERE t.owner_id=? AND t.thread_id=?
            ) turns ORDER BY created_at DESC,origin DESC,sort_id DESC LIMIT ?
            """;

    record Stored(ConversationTurn turn, String assistant, Filters filters, AgentSources.Versions versions) {}
    record NewTurn(UUID id, String question, AgentReply reply, String assistant, Filters filters, boolean readOnly,
                   AgentSources.Versions versions) {}

    private final JdbcTemplate db;
    private final ObjectMapper json;

    ConversationStore(JdbcTemplate db, ObjectMapper json) {
        this.db = db;
        this.json = json;
    }

    List<ConversationSummary> summaries(UUID owner) {
        return db.query("""
                SELECT thread_id,question,updated_at FROM (
                    SELECT DISTINCT ON (thread_id) thread_id,question,
                           max(created_at) OVER (PARTITION BY thread_id) AS updated_at
                    FROM (
                        SELECT thread_id,question,created_at,id::text AS sort_id,1 AS origin
                        FROM visible_conversation_turns WHERE owner_id=?
                        UNION ALL
                        SELECT thread_id,question,created_at,lpad(id::text,20,'0'),0
                        FROM visible_legacy_conversation_turns WHERE owner_id=?
                    ) t ORDER BY thread_id,created_at,origin,sort_id
                ) titles ORDER BY updated_at DESC,thread_id
                """, (rs, i) -> new ConversationSummary(rs.getObject(1, UUID.class),
                AgentTurnTools.clip(rs.getString(2).strip().replaceAll("\\s+", " "), 80), rs.getTimestamp(3).toInstant()),
                owner, owner);
    }

    /** Latest first, so context can take a verified contiguous suffix. */
    List<Stored> recent(UUID owner, UUID thread, int limit) {
        return db.query(CONTEXT_SQL, (rs, i) -> {
            var created = rs.getTimestamp("created_at").toInstant();
            var encodedReply = rs.getString("reply");
            var assistant = rs.getString("assistant_context");
            var readOnly = rs.getBoolean("read_only");
            var filters = rs.getString("filters");
            try {
                AgentReply reply;
                if (encodedReply == null) {
                    var citations = json.readTree(rs.getString("legacy_citations")).path("items");
                    reply = new AgentReply(thread, AgentStatus.ANSWER, rs.getString("legacy_answer"), List.of(),
                            json.readerFor(CITATIONS).readValue(citations), null, null);
                    var candidates = reply.citations().stream().limit(12)
                            .map(c -> new AgentTurnTools.Candidate(c.id(), "note", AgentTurnTools.clip(c.title(), 100)))
                            .toList();
                    assistant = assistant(reply.status(), reply.text(), candidates, true);
                } else {
                    reply = json.readValue(encodedReply, AgentReply.class);
                    if (reply.status() == AgentStatus.PROPOSAL && !rs.getBoolean("active")) {
                        reply = new AgentReply(thread, AgentStatus.CANCELLED, INACTIVE, reply.steps(), reply.citations(), null, null);
                        assistant = assistant(reply.status(), reply.text(), List.of(), readOnly);
                    }
                    // This includes expired proposals and decisions made before step summaries were updated.
                    if (reply.status() == AgentStatus.CANCELLED || reply.status() == AgentStatus.CONFIRMED)
                        reply = resolved(reply, reply);
                }
                return new Stored(new ConversationTurn(rs.getString("question"), reply, created, readOnly), assistant,
                        filters == null ? null : json.readValue(filters, Filters.class),
                        new AgentSources.Versions(json.readValue(rs.getString("note_versions"), VERSIONS),
                                json.readValue(rs.getString("task_versions"), VERSIONS)));
            } catch (java.io.IOException e) { throw new IllegalStateException("Invalid persisted conversation turn", e); }
        }, owner, thread, owner, thread, limit);
    }

    void insert(UUID owner, UUID thread, NewTurn turn) {
        db.update("""
                INSERT INTO conversation_turns(id,owner_id,thread_id,question,reply,assistant_context,filters,read_only,
                                               note_versions,task_versions,proposal_id)
                VALUES(?,?,?,?,?::jsonb,?,?::jsonb,?,?::jsonb,?::jsonb,?)
                """, turn.id(), owner, thread, turn.question(), encode(turn.reply()), turn.assistant(),
                turn.filters() == null ? null : encode(turn.filters()), turn.readOnly(), encode(turn.versions().notes()),
                encode(turn.versions().tasks()), turn.reply().proposal() == null ? null : turn.reply().proposal().id());
    }

    void discard(UUID owner, UUID thread, NewTurn turn) {
        db.update("DELETE FROM conversation_turns WHERE owner_id=? AND thread_id=? AND id=?", owner, thread, turn.id());
    }

    AgentReply resolve(UUID owner, UUID thread, UUID proposal, AgentReply decision) {
        // The legacy endpoint stages proposals without a conversation turn.
        var original = db.query("""
                SELECT reply FROM conversation_turns WHERE owner_id=? AND thread_id=? AND proposal_id=? AND NOT read_only
                """, (rs, i) -> decode(rs.getString(1)), owner, thread, proposal).stream().findFirst();
        if (original.isEmpty()) return decision;
        var reply = resolved(original.get(), decision);
        var saved = decision.tasks() != null ? decision.tasks()
                : decision.task() == null ? List.<UserTask>of() : List.of(decision.task());
        var versions = new HashMap<UUID, Long>();
        for (var task : saved) versions.put(task.id(), task.version());
        var candidates = new ArrayList<AgentTurnTools.Candidate>();
        var noteVersions = new HashMap<UUID, Long>();
        var note = decision.note();
        if (note != null) {
            noteVersions.put(note.id(), note.version());
            candidates.add(new AgentTurnTools.Candidate(note.id(), "note", AgentTurnTools.clip(note.title(), 100)));
        }
        for (var t : saved) candidates.add(new AgentTurnTools.Candidate(t.id(), "task", AgentTurnTools.clip(t.title(), 100)));
        // Advance all selected dependencies before the BEFORE_COMMIT invalidation listeners run.
        // Unselected tasks remain sources at their original versions.
        db.update("""
                UPDATE conversation_turns SET reply=?::jsonb - 'proposal', assistant_context=?,
                       task_versions=task_versions || ?::jsonb, note_versions=note_versions || ?::jsonb
                WHERE owner_id=? AND thread_id=? AND proposal_id=? AND NOT read_only
                """, encode(reply), assistant(reply.status(), reply.text(), candidates, false),
                encode(versions), encode(noteVersions), owner, thread, proposal);
        return reply;
    }

    AgentReply replayGroup(UUID owner, AgentDecisionRequest request) {
        // Return the original result, never reconstruct a new approval from client-supplied task IDs.
        var reply = db.query("""
                SELECT reply FROM visible_conversation_turns
                WHERE owner_id=? AND thread_id=? AND proposal_id=? AND NOT read_only
                """, (rs, i) -> decode(rs.getString(1)), owner, request.threadId(), request.proposalId()).stream().findFirst()
                .orElseThrow(() -> ApiFailure.conflict(null));
        var selected = request.selectedTaskIds();
        if (reply.status() != AgentStatus.CONFIRMED || reply.tasks() == null || reply.tasks().size() != selected.size()
                || !reply.tasks().stream().allMatch(task -> selected.contains(task.id()))) throw ApiFailure.conflict(null);
        var edit = request.noteEdit();
        if ((reply.note() == null) != (edit == null)) throw ApiFailure.invalid();
        if (edit != null && (!reply.note().title().equals(edit.title()) || !reply.note().text().equals(edit.text())
                || !reply.tasks().stream().allMatch(t -> t.title().equals(edit.taskTitles().get(selected.indexOf(t.id()))))))
            throw ApiFailure.conflict(null);
        return reply;
    }

    private AgentReply decode(String value) {
        try { return json.readValue(value, AgentReply.class); }
        catch (JsonProcessingException e) { throw new IllegalStateException("Invalid persisted conversation turn", e); }
    }

    void deactivate(UUID owner, UUID thread) {
        db.update("""
                UPDATE conversation_turns SET reply=(reply - 'proposal') || ?::jsonb, assistant_context=?
                WHERE owner_id=? AND thread_id=? AND reply->>'status'='PROPOSAL'
                """, inactive(), assistant(AgentStatus.CANCELLED, INACTIVE, List.of(), false), owner, thread);
    }

    void expireProposals() {
        db.update("""
                UPDATE conversation_turns c SET reply=(c.reply - 'proposal') || ?::jsonb, assistant_context=?
                FROM agent_proposals p
                WHERE c.proposal_id=p.id AND p.state='STALE' AND c.reply->>'status'='PROPOSAL'
                """, inactive(), assistant(AgentStatus.CANCELLED, INACTIVE, List.of(), false));
    }

    @TransactionalEventListener(phase = TransactionPhase.BEFORE_COMMIT)
    void forget(AgentSources.Changed changed) {
        String dependency = changed.task() ? "task_versions" : "note_versions";
        db.update("DELETE FROM conversation_turns c WHERE c.owner_id=? AND jsonb_exists(c." + dependency + ",?) "
                + "AND NOT EXISTS (SELECT FROM visible_conversation_turns v WHERE v.id=c.id)",
                changed.owner(), changed.id().toString());
    }

    private String inactive() { return encode(Map.of("status", AgentStatus.CANCELLED, "text", INACTIVE)); }

    private static AgentReply resolved(AgentReply original, AgentReply decision) {
        var steps = original.steps().stream().map(step -> switch (step.tool()) {
            case "create_task", "update_task", "batch_tasks", "create_note" -> new AgentStep(step.tool(), decision.text(), step.success());
            default -> step;
        }).toList();
        return new AgentReply(original.threadId(), decision.status(), decision.text(), steps, original.citations(),
                null, decision.task(), decision.tasks(), decision.note());
    }

    String assistant(AgentStatus status, String text, List<AgentTurnTools.Candidate> candidates, boolean readOnly) {
        String excerpt = AgentTurnTools.clip(text, 1600);
        int count = candidates.size();
        for (;;) {
            String encoded = encode(Map.of("status", status, "text", excerpt, "candidates", candidates.subList(0, count),
                    "readOnly", readOnly));
            if (encoded.length() <= 4000) return encoded;
            if (excerpt.length() > 400) excerpt = AgentTurnTools.clip(excerpt, excerpt.length() / 2);
            else count--;
        }
    }

    private String encode(Object value) {
        try { return json.writeValueAsString(value); }
        catch (JsonProcessingException e) { throw new IllegalStateException("Cannot encode conversation turn", e); }
    }
}
