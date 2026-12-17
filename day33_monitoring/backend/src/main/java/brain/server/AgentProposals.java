package brain.server;

import brain.api.AgentDecision;
import brain.api.AgentDecisionRequest;
import brain.api.AgentProposal;
import brain.api.AgentReply;
import brain.api.AgentStatus;
import brain.api.TaskWrite;
import brain.api.UserTask;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.sql.Timestamp;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CancellationException;
import java.util.function.BooleanSupplier;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;

@Service
class AgentProposals {
    static final Duration TTL = Duration.ofMinutes(10);
    private record Payload(TaskWrite after, Map<UUID, Long> notes, Map<UUID, Long> tasks) {
        AgentSources.Versions versions() { return new AgentSources.Versions(notes, tasks); }
    }
    private record Pending(UUID taskId, Instant expiresAt, String state, String payload) {}

    private final JdbcTemplate db;
    private final ObjectMapper json;
    private final NoteStore notes;
    private final TaskStore tasks;
    private final AgentSources sources;
    private final ConversationStore conversations;

    AgentProposals(JdbcTemplate db, ObjectMapper json, NoteStore notes, TaskStore tasks, AgentSources sources,
                   ConversationStore conversations) {
        this.db = db;
        this.json = json;
        this.notes = notes;
        this.tasks = tasks;
        this.sources = sources;
        this.conversations = conversations;
    }

    @Transactional(timeout = 5)
    public void enterReadOnly(UUID owner, UUID thread, BooleanSupplier cancelled) {
        notes.lockOwner(owner);
        if (cancelled.getAsBoolean()) throw new CancellationException();
        db.update("""
                UPDATE agent_proposals SET state='STALE',payload=NULL
                WHERE owner_id=? AND thread_id=? AND state='PENDING'
                """, owner, thread);
        conversations.deactivate(owner, thread);
    }

    @Transactional(timeout = 5)
    public void record(UUID owner, UUID thread, ConversationStore.NewTurn turn, BooleanSupplier cancelled) {
        notes.lockOwner(owner);
        if (cancelled.getAsBoolean()) throw new CancellationException();
        var proposal = turn.reply().proposal();
        if (proposal != null) {
            if (turn.readOnly() || !Instant.now().isBefore(proposal.expiresAt())) throw ApiFailure.conflict(null);
            stage(owner, thread, proposal, turn.versions());
        } else if (!sources.current(owner, turn.versions())) throw ApiFailure.conflict(null);
        conversations.insert(owner, thread, turn);
        TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
            @Override public void beforeCommit(boolean readOnly) {
                if (cancelled.getAsBoolean()) throw new CancellationException();
            }
        });
    }

    @Transactional(timeout = 5)
    public void discard(UUID owner, UUID thread, ConversationStore.NewTurn turn) {
        notes.lockOwner(owner);
        var proposal = turn.reply().proposal();
        if (proposal != null) db.update("""
                DELETE FROM agent_proposals WHERE owner_id=? AND thread_id=? AND id=? AND state IN ('PENDING','STALE')
                """, owner, thread, proposal.id());
        conversations.discard(owner, thread, turn);
    }

    @Transactional(timeout = 5)
    public void stage(UUID owner, UUID thread, AgentProposal proposal, AgentSources.Versions versions) {
        // Same lock order as note/task writes and decisions. No model calls inside this transaction.
        notes.lockOwner(owner);
        if (!sources.current(owner, versions)) throw ApiFailure.conflict(null);
        db.update("""
                INSERT INTO agent_proposals(id,owner_id,thread_id,task_id,expires_at,delete_after,state,payload)
                VALUES(?,?,?,?,?,?,'PENDING',?::jsonb)
                """, proposal.id(), owner, thread, proposal.taskId(), Timestamp.from(proposal.expiresAt()),
                Timestamp.from(proposal.expiresAt().plus(Duration.ofDays(1))),
                encode(new Payload(proposal.after(), versions.notes(), versions.tasks())));
    }

    @Transactional(timeout = 5)
    public AgentReply decide(UUID owner, AgentDecisionRequest request) {
        notes.lockOwner(owner);
        var pending = db.query("""
                SELECT task_id,expires_at,state,payload FROM agent_proposals
                WHERE owner_id=? AND thread_id=? AND id=? FOR UPDATE
                """, (rs, i) -> new Pending(rs.getObject(1, UUID.class), rs.getTimestamp(2).toInstant(),
                rs.getString(3), rs.getString(4)), owner, request.threadId(), request.proposalId())
                .stream().findFirst().orElseThrow(ApiFailure::missing);

        boolean confirm = request.decision() == AgentDecision.CONFIRM;
        if (pending.state().equals("CONFIRMED") && confirm) {
            var task = tasks.agentTask(owner, pending.taskId());
            if (task == null) throw ApiFailure.conflict(null);
            return confirmed(request.threadId(), task);
        }
        if (pending.state().equals("CANCELLED") && !confirm) return cancelled(request.threadId());
        if (!pending.state().equals("PENDING") || !Instant.now().isBefore(pending.expiresAt())) {
            throw ApiFailure.conflict(null);
        }
        if (!confirm) {
            finish(owner, request.proposalId(), "CANCELLED");
            var decision = cancelled(request.threadId());
            conversations.resolve(owner, request.threadId(), request.proposalId(), decision);
            return decision;
        }

        var payload = decode(pending.payload());
        if (!sources.current(owner, payload.versions())) throw ApiFailure.conflict(null);
        var after = payload.after();
        if (after.noteId() != null && sources.publicNote(owner, after.noteId()) == null) throw ApiFailure.conflict(null);
        UserTask result;
        try {
            result = tasks.save(owner, pending.taskId(), request.proposalId(), after);
        } catch (ApiFailure ex) {
            if (ex.status == 404) throw ApiFailure.conflict(null);
            throw ex;
        }
        finish(owner, request.proposalId(), "CONFIRMED");
        var decision = confirmed(request.threadId(), result);
        conversations.resolve(owner, request.threadId(), request.proposalId(), decision);
        return decision;
    }

    private void finish(UUID owner, UUID id, String state) {
        db.update("UPDATE agent_proposals SET state=?,payload=NULL WHERE owner_id=? AND id=?", state, owner, id);
    }

    @Scheduled(fixedDelay = 60000)
    @Transactional(timeout = 5)
    public void expire() {
        db.update("UPDATE agent_proposals SET state='STALE',payload=NULL WHERE state='PENDING' AND expires_at<=now()");
        conversations.expireProposals();
        db.update("DELETE FROM agent_proposals WHERE delete_after<=now()");
    }

    private static AgentReply confirmed(UUID thread, UserTask task) {
        return new AgentReply(thread, AgentStatus.CONFIRMED, "Задача сохранена.", List.of(), List.of(), null, task);
    }

    private static AgentReply cancelled(UUID thread) {
        return new AgentReply(thread, AgentStatus.CANCELLED, "Изменение отменено.", List.of(), List.of(), null, null);
    }

    private String encode(Payload payload) {
        try { return json.writeValueAsString(payload); }
        catch (JsonProcessingException e) { throw new IllegalStateException("Cannot encode proposal", e); }
    }

    private Payload decode(String payload) {
        try { return json.readValue(payload, Payload.class); }
        catch (JsonProcessingException e) { throw new IllegalStateException("Cannot decode proposal", e); }
    }
}
