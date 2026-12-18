package brain.server;

import brain.api.AgentAction;
import brain.api.AgentChange;
import brain.api.AgentNoteEdit;
import brain.api.NoteWrite;
import brain.api.TaskPriority;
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
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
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
    private record Write(UUID taskId, TaskWrite after) {}
    private record NoteTargets(UUID id, List<UUID> taskIds) {}
    private record Payload(TaskWrite after, Map<UUID, Long> notes, Map<UUID, Long> tasks, List<Write> changes,
                           NoteTargets note) {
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
        var changes = proposal.changes();
        NoteTargets note = null;
        if (proposal.action() == AgentAction.CREATE_NOTE) {
            var draft = proposal.note();
            if (draft == null || draft.id() == null || proposal.after() != null || proposal.taskId() != null
                    || proposal.before() != null || changes == null || changes.size() > 10) throw ApiFailure.invalid();
            var expected = noteTasks(draft.id(), new AgentNoteEdit(draft.title(), draft.text(),
                    changes.stream().map(c -> c.after().title()).toList()));
            var ids = new ArrayList<UUID>();
            for (var c : changes) {
                if (c.action() != AgentAction.CREATE_TASK || c.taskId() == null || ids.contains(c.taskId())
                        || c.before() != null || !expected.get(ids.size()).equals(c.after())) throw ApiFailure.invalid();
                ids.add(c.taskId());
            }
            note = new NoteTargets(draft.id(), ids);
        } else if (proposal.note() != null || changes != null && (changes.size() < 2 || changes.size() > 10
                || !changes.getFirst().equals(new AgentChange(proposal.action(), proposal.taskId(), proposal.after(), proposal.before()))
                || changes.stream().map(AgentChange::taskId).distinct().count() != changes.size())) throw ApiFailure.invalid();
        // A group has no single target. Its own ID marks the group after the pending payload is erased.
        // A note has neither legacy after nor changes: older servers cannot apply only its tasks.
        var payload = new Payload(changes == null ? proposal.after() : null, versions.notes(), versions.tasks(),
                changes == null || note != null ? null : changes.stream().map(c -> new Write(c.taskId(), c.after())).toList(), note);
        db.update("""
                INSERT INTO agent_proposals(id,owner_id,thread_id,task_id,expires_at,delete_after,state,payload)
                VALUES(?,?,?,?,?,?,'PENDING',?::jsonb)
                """, proposal.id(), owner, thread, changes == null ? proposal.taskId() : proposal.id(),
                Timestamp.from(proposal.expiresAt()), Timestamp.from(proposal.expiresAt().plus(Duration.ofDays(1))),
                encode(payload));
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
        boolean group = pending.taskId().equals(request.proposalId());
        var edit = request.noteEdit();
        if (edit != null && (!confirm || !group || request.selectedTaskIds() == null || edit.taskTitles() == null
                || edit.taskTitles().size() != request.selectedTaskIds().size())) throw ApiFailure.invalid();
        var selected = new HashSet<UUID>();
        if (request.selectedTaskIds() != null) {
            if (!confirm || !group || (edit == null && request.selectedTaskIds().isEmpty()) || request.selectedTaskIds().size() > 10)
                throw ApiFailure.invalid();
            for (var id : request.selectedTaskIds()) if (id == null || !selected.add(id)) throw ApiFailure.invalid();
        } else if (group && confirm) throw ApiFailure.invalid();
        if (pending.state().equals("CONFIRMED") && confirm) {
            if (group) return conversations.replayGroup(owner, request);
            var task = tasks.agentTask(owner, pending.taskId());
            if (task == null) throw ApiFailure.conflict(null);
            return confirmed(request.threadId(), task);
        }
        if (pending.state().equals("CANCELLED") && !confirm) return cancelled(request.threadId(), group);
        if (!pending.state().equals("PENDING") || !Instant.now().isBefore(pending.expiresAt())) {
            throw ApiFailure.conflict(null);
        }
        if (!confirm) {
            finish(owner, request.proposalId(), "CANCELLED");
            return conversations.resolve(owner, request.threadId(), request.proposalId(), cancelled(request.threadId(), group));
        }

        var payload = decode(pending.payload());
        if (!sources.current(owner, payload.versions())) throw ApiFailure.conflict(null);
        if ((payload.note() != null) != (edit != null)) throw ApiFailure.invalid();
        if (payload.note() != null) {
            if (payload.changes() != null || payload.after() != null || !payload.note().taskIds().containsAll(selected))
                throw ApiFailure.invalid();
            var decision = createNote(owner, request, payload.note());
            finish(owner, request.proposalId(), "CONFIRMED");
            return conversations.resolve(owner, request.threadId(), request.proposalId(), decision);
        }
        if (group != (payload.changes() != null)) throw ApiFailure.conflict(null);
        var writes = group ? selectedWrites(payload.changes(), selected) : List.of(new Write(pending.taskId(), payload.after()));
        var results = new ArrayList<UserTask>();
        try {
            // The locked proposal serializes group retries. Each individual task save needs its own request key.
            for (var write : writes) {
                var note = write.after().noteId();
                if (note != null && sources.publicNote(owner, note) == null) throw ApiFailure.conflict(null);
                results.add(tasks.save(owner, write.taskId(), group ? UUID.randomUUID() : request.proposalId(), write.after()));
            }
        } catch (ApiFailure ex) {
            if (ex.status == 404) throw ApiFailure.conflict(null);
            throw ex;
        }
        finish(owner, request.proposalId(), "CONFIRMED");
        var decision = group ? new AgentReply(request.threadId(), AgentStatus.CONFIRMED,
                "Сохранено задач: " + results.size() + " из " + payload.changes().size() + ".",
                List.of(), List.of(), null, null, List.copyOf(results)) : confirmed(request.threadId(), results.getFirst());
        return conversations.resolve(owner, request.threadId(), request.proposalId(), decision);
    }

    private static NoteWrite noteWrite(AgentNoteEdit edit) {
        if (edit.title() == null || edit.title().isBlank()) throw ApiFailure.invalid();
        var body = new NoteWrite(0L, edit.text(), edit.title(), List.of(), null, false, false, false, List.of());
        NoteValidation.write(body);
        return body;
    }

    // Both the tool and the edited confirmation must satisfy the same creation-only policy.
    static List<TaskWrite> noteTasks(UUID noteId, AgentNoteEdit edit) {
        noteWrite(edit);
        var titles = new HashSet<String>();
        var writes = new ArrayList<TaskWrite>();
        for (var title : edit.taskTitles()) {
            var task = new TaskWrite(0L, title, null, null, TaskPriority.NORMAL, false, noteId);
            TaskStore.validate(task);
            if (!titles.add(title.strip())) throw ApiFailure.invalid();
            writes.add(task);
        }
        return writes;
    }

    private AgentReply createNote(UUID owner, AgentDecisionRequest request, NoteTargets targets) {
        var writes = noteTasks(targets.id(), request.noteEdit());
        try {
            // Only the proposal lock controls retries; never reuse an externally known key from the notes API.
            var note = notes.save(owner, targets.id(), UUID.randomUUID(), noteWrite(request.noteEdit()));
            var results = new ArrayList<UserTask>();
            for (int i = 0; i < writes.size(); i++) {
                results.add(tasks.save(owner, request.selectedTaskIds().get(i), UUID.randomUUID(), writes.get(i)));
            }
            String text = "Заметка сохранена." + (targets.taskIds().isEmpty() ? "" :
                    " Создано связанных задач: " + results.size() + " из " + targets.taskIds().size() + ".");
            return new AgentReply(request.threadId(), AgentStatus.CONFIRMED, text, List.of(), List.of(),
                    null, null, List.copyOf(results), note);
        } catch (ApiFailure ex) {
            // A collision must not expose an existing private note in an optimistic conflict response.
            if (ex.status == 404 || ex.status == 409) throw ApiFailure.conflict(null);
            throw ex;
        }
    }

    private static List<Write> selectedWrites(List<Write> changes, Set<UUID> selected) {
        var writes = changes.stream().filter(c -> selected.contains(c.taskId())).toList();
        if (writes.size() != selected.size()) throw ApiFailure.invalid();
        return writes;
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

    private static AgentReply cancelled(UUID thread, boolean group) {
        return new AgentReply(thread, AgentStatus.CANCELLED, group ? "Изменения отменены." : "Изменение отменено.",
                List.of(), List.of(), null, null);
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
