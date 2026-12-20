CREATE TABLE agent_proposals (
    id uuid PRIMARY KEY,
    owner_id uuid NOT NULL REFERENCES brain_users(id) ON DELETE CASCADE,
    thread_id uuid NOT NULL,
    task_id uuid NOT NULL,
    expires_at timestamptz NOT NULL,
    delete_after timestamptz NOT NULL,
    state text NOT NULL CHECK (state IN ('PENDING','CONFIRMED','CANCELLED','STALE')),
    payload jsonb,
    CHECK ((state = 'PENDING') = (payload IS NOT NULL))
);

CREATE INDEX agent_proposals_retention ON agent_proposals (delete_after);
CREATE INDEX agent_proposals_pending_expiry ON agent_proposals (expires_at) WHERE state='PENDING';
CREATE INDEX agent_proposals_pending_owner ON agent_proposals (owner_id) WHERE state='PENDING';
