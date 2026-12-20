CREATE TABLE tasks (
    id uuid PRIMARY KEY,
    owner_id uuid NOT NULL REFERENCES brain_users(id) ON DELETE CASCADE,
    version bigint NOT NULL CHECK (version BETWEEN 1 AND 9007199254740991),
    cursor bigint NOT NULL CHECK (cursor BETWEEN 1 AND 9007199254740991),
    title text NOT NULL,
    description text,
    due_date date,
    priority text NOT NULL CHECK (priority IN ('LOW', 'NORMAL', 'HIGH')),
    done boolean NOT NULL,
    note_id uuid,
    updated_at timestamptz NOT NULL,
    deleted boolean NOT NULL DEFAULT false,
    UNIQUE (owner_id, id),
    UNIQUE (owner_id, cursor)
);

CREATE INDEX tasks_owner_active ON tasks(owner_id) WHERE NOT deleted;
CREATE INDEX tasks_note_active ON tasks(owner_id, note_id) WHERE NOT deleted AND note_id IS NOT NULL;

CREATE TABLE task_requests (
    owner_id uuid NOT NULL REFERENCES brain_users(id) ON DELETE CASCADE,
    request_id uuid NOT NULL,
    task_id uuid NOT NULL,
    operation text NOT NULL,
    fingerprint bytea,
    PRIMARY KEY (owner_id, request_id),
    FOREIGN KEY (owner_id, task_id) REFERENCES tasks(owner_id, id) ON DELETE CASCADE
);
CREATE INDEX task_requests_task ON task_requests(owner_id, task_id);

-- Copy checklists from notes once. IDs remain stable when unique; a duplicated
-- legacy UUID gets a deterministic replacement so no user content is dropped.
WITH expanded AS (
    SELECT n.owner_id,
           n.id AS note_id,
           t.ord,
           (t.value ->> 'id')::uuid AS old_id,
           t.value ->> 'text' AS title,
           COALESCE((t.value ->> 'done')::boolean, false) AS done,
           CASE WHEN (t.value ->> 'dueDate') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
                THEN (t.value ->> 'dueDate')::date END AS due_date
    FROM notes n
    CROSS JOIN LATERAL jsonb_array_elements(n.tasks) WITH ORDINALITY AS t(value, ord)
    WHERE NOT n.deleted AND jsonb_typeof(n.tasks) = 'array'
),
ranked AS (
    SELECT expanded.*,
           row_number() OVER (PARTITION BY old_id ORDER BY owner_id, note_id, ord) AS same_id
    FROM expanded
),
numbered AS (
    SELECT owner_id,
           note_id,
           ord,
           title,
           done,
           due_date,
           CASE WHEN same_id = 1 THEN old_id
                ELSE md5(owner_id::text || ':' || note_id::text || ':' || ord || ':' || old_id::text)::uuid END AS id,
           row_number() OVER (PARTITION BY owner_id ORDER BY note_id, ord) AS owner_rank
    FROM ranked
    WHERE title IS NOT NULL AND btrim(title) <> ''
),
inserted AS (
    INSERT INTO tasks(id, owner_id, version, cursor, title, description, due_date, priority, done, note_id, updated_at, deleted)
    SELECT numbered.id, numbered.owner_id, 1, users.cursor + numbered.owner_rank, left(numbered.title, 2000),
           NULL, numbered.due_date, 'NORMAL', numbered.done, numbered.note_id, now(), false
    FROM numbered
    JOIN brain_users users ON users.id = numbered.owner_id
    RETURNING owner_id, cursor
)
UPDATE brain_users users
SET cursor = greatest_cursor.value
FROM (SELECT owner_id, max(cursor) AS value FROM inserted GROUP BY owner_id) greatest_cursor
WHERE users.id = greatest_cursor.owner_id;
