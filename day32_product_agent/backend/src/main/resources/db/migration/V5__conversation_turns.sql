CREATE TABLE conversation_turns (
    id uuid PRIMARY KEY,
    owner_id uuid NOT NULL REFERENCES brain_users(id) ON DELETE CASCADE,
    thread_id uuid NOT NULL,
    question text NOT NULL,
    reply jsonb NOT NULL,
    assistant_context text NOT NULL,
    filters jsonb,
    read_only boolean NOT NULL,
    note_versions jsonb NOT NULL,
    task_versions jsonb NOT NULL,
    proposal_id uuid UNIQUE,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    CHECK (NOT read_only OR proposal_id IS NULL)
);

CREATE INDEX conversation_turns_thread ON conversation_turns (owner_id, thread_id, created_at DESC, id);
CREATE INDEX conversation_proposals_dialog ON agent_proposals (owner_id, thread_id) WHERE state='PENDING';

-- Old turns remain in place. Apply the same dependency predicate as Knowledge.history.
CREATE VIEW visible_legacy_conversation_turns AS
SELECT t.* FROM brain_turns t WHERE NOT EXISTS (
    SELECT FROM brain_thread_notes d LEFT JOIN notes n
      ON (n.owner_id,n.id,n.version)=(d.owner_id,d.note_id,d.version)
    WHERE (d.owner_id,d.thread_id)=(t.owner_id,t.thread_id)
      AND (n.id IS NULL OR n.private_note OR n.deleted)
);

-- Check eligibility on every read, including the list (no stale question-derived titles).
CREATE VIEW visible_conversation_turns AS
SELECT c.* FROM conversation_turns c
WHERE NOT EXISTS (
    SELECT FROM jsonb_each_text(c.note_versions) d LEFT JOIN notes n
      ON (n.owner_id,n.id,n.version)=(c.owner_id,d.key::uuid,d.value::bigint)
    WHERE n.id IS NULL OR n.deleted OR n.private_note
) AND NOT EXISTS (
    SELECT FROM jsonb_each_text(c.task_versions) d LEFT JOIN tasks t
      ON (t.owner_id,t.id,t.version)=(c.owner_id,d.key::uuid,d.value::bigint)
    LEFT JOIN notes n ON (n.owner_id,n.id)=(t.owner_id,t.note_id)
    WHERE t.id IS NULL OR t.deleted OR (t.note_id IS NOT NULL AND (n.id IS NULL OR n.deleted OR n.private_note))
);
