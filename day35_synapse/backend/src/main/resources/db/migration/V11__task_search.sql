-- A rebuildable index, independent of the sync cursors, idempotency keys and chat.
-- One row per eligible task. A pending row already supports FTS, even without E5.
CREATE TABLE brain_task_search (
    owner_id uuid NOT NULL,
    task_id uuid NOT NULL,
    version bigint NOT NULL,
    lexemes tsvector NOT NULL,
    embeddings vector(384)[],
    retry_at timestamptz DEFAULT now(),
    PRIMARY KEY (owner_id, task_id),
    FOREIGN KEY (owner_id, task_id) REFERENCES tasks(owner_id, id) ON DELETE CASCADE
);
CREATE INDEX brain_task_search_pending ON brain_task_search(retry_at) WHERE retry_at IS NOT NULL;

CREATE VIEW brain_searchable_tasks AS
SELECT t.* FROM tasks t WHERE NOT t.deleted AND (t.note_id IS NULL OR EXISTS (
    SELECT 1 FROM notes n WHERE n.owner_id=t.owner_id AND n.id=t.note_id AND NOT n.deleted AND NOT n.private_note
));

CREATE FUNCTION brain_task_words(title text, description text) RETURNS tsvector
LANGUAGE sql IMMUTABLE AS $$
    SELECT to_tsvector('simple', body) || to_tsvector('russian', body) || to_tsvector('english', body)
    FROM (SELECT title || ' ' || coalesce(description,'') AS body) input
$$;

-- Also covers writes by an older API after rollback. Never do inference in a trigger.
CREATE FUNCTION brain_refresh_task_search() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    DELETE FROM brain_task_search WHERE owner_id=NEW.owner_id AND task_id=NEW.id;
    INSERT INTO brain_task_search(owner_id, task_id, version, lexemes)
    SELECT owner_id, id, version, brain_task_words(title,description)
    FROM brain_searchable_tasks WHERE owner_id=NEW.owner_id AND id=NEW.id;
    RETURN NULL;
END $$;
CREATE TRIGGER brain_task_changed AFTER INSERT OR UPDATE ON tasks
FOR EACH ROW EXECUTE FUNCTION brain_refresh_task_search();

CREATE FUNCTION brain_refresh_linked_search() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    DELETE FROM brain_task_search s USING tasks t
    WHERE s.owner_id=t.owner_id AND s.task_id=t.id AND t.owner_id=NEW.owner_id AND t.note_id=NEW.id;
    INSERT INTO brain_task_search(owner_id, task_id, version, lexemes)
    SELECT owner_id, id, version, brain_task_words(title,description)
    FROM brain_searchable_tasks WHERE owner_id=NEW.owner_id AND note_id=NEW.id;
    RETURN NULL;
END $$;
CREATE TRIGGER brain_task_visibility AFTER UPDATE ON notes FOR EACH ROW
WHEN (OLD.private_note <> NEW.private_note OR OLD.deleted <> NEW.deleted)
EXECUTE FUNCTION brain_refresh_linked_search();

INSERT INTO brain_task_search(owner_id, task_id, version, lexemes)
SELECT owner_id, id, version, brain_task_words(title,description) FROM brain_searchable_tasks;
