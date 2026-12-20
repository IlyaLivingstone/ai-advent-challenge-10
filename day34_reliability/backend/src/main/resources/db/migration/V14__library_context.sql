-- Library only: deliberately absent from brain_metadata, passage vectors and chat retrieval.
ALTER TABLE notes ADD COLUMN context_terms text[] NOT NULL DEFAULT '{}'
    CHECK (cardinality(context_terms) <= 4);

-- Protect edits even from an older writer during a rollback.
CREATE FUNCTION brain_clear_context() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    NEW.context_terms := '{}';
    RETURN NEW;
END $$;
CREATE TRIGGER brain_clear_context BEFORE UPDATE ON notes FOR EACH ROW
    WHEN (OLD.version <> NEW.version OR OLD.text IS DISTINCT FROM NEW.text
          OR NEW.private_note OR NEW.deleted OR NEW.status <> 'READY')
    EXECUTE FUNCTION brain_clear_context();
