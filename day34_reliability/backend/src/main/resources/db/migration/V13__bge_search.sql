-- Only derived vectors change. Preserve passages, FTS, note versions and chat evidence.
ALTER TABLE brain_chunks ALTER COLUMN embedding TYPE vector(1024) USING NULL::vector(1024);
ALTER TABLE brain_task_search ALTER COLUMN embeddings TYPE vector(1024)[] USING NULL::vector(1024)[];
UPDATE brain_task_search SET retry_at=now();
ALTER TABLE notes ADD COLUMN search_terms text[] NOT NULL DEFAULT '{}';

-- Metadata is a search signal, never a passage that can be quoted by RAG.
CREATE TABLE brain_note_search (
    owner_id uuid NOT NULL, note_id uuid NOT NULL, version bigint NOT NULL,
    generation bigint GENERATED ALWAYS AS IDENTITY,
    lexemes tsvector NOT NULL, embedding vector(1024), retry_at timestamptz DEFAULT now(),
    PRIMARY KEY (owner_id,note_id), FOREIGN KEY (owner_id,note_id) REFERENCES notes(owner_id,id) ON DELETE CASCADE
);
CREATE INDEX brain_note_retry ON brain_note_search(retry_at) WHERE retry_at IS NOT NULL;
CREATE INDEX brain_note_words ON brain_note_search USING gin(lexemes);
CREATE FUNCTION brain_metadata(n notes) RETURNS text LANGUAGE sql STABLE AS $$
    SELECT concat_ws(' ',n.title,n.category,array_to_string(n.tags,' '),array_to_string(n.search_terms,' '),n.summary)
$$;
CREATE FUNCTION brain_refresh_metadata() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    DELETE FROM brain_note_search WHERE owner_id=NEW.owner_id AND note_id=NEW.id;
    IF NOT NEW.deleted AND NOT NEW.private_note THEN
        INSERT INTO brain_note_search(owner_id,note_id,version,lexemes)
        VALUES(NEW.owner_id,NEW.id,NEW.version,brain_task_words(brain_metadata(NEW),null));
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER brain_metadata_changed AFTER INSERT OR UPDATE OF version,private_note,deleted,title,tags,category,summary,search_terms
    ON notes FOR EACH ROW EXECUTE FUNCTION brain_refresh_metadata();
INSERT INTO brain_note_search(owner_id,note_id,version,lexemes)
SELECT owner_id,id,version,brain_task_words(brain_metadata(n),null) FROM notes n WHERE NOT deleted AND NOT private_note;

-- Both chat and interactive search rank original passages with the same metadata signal.
CREATE VIEW brain_search_passages AS
SELECT b.owner_id,b.note_id,b.version,b.ordinal,b.passage,b.embedding,b.lexemes,
       s.embedding AS metadata_embedding,s.lexemes AS metadata_words
FROM brain_chunks b JOIN notes n ON (n.owner_id,n.id,n.version)=(b.owner_id,b.note_id,b.version)
LEFT JOIN brain_note_search s ON (s.owner_id,s.note_id,s.version)=(b.owner_id,b.note_id,b.version)
WHERE NOT n.private_note AND NOT n.deleted;
CREATE FUNCTION brain_similarity(body vector, metadata vector, query_vector vector) RETURNS float8
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
    SELECT greatest(1-(body <=> query_vector),1-(metadata <=> query_vector))
$$;

-- Preserve the original lexemes; also match the other spelling in existing passages.
CREATE FUNCTION brain_query_words(q text, web boolean) RETURNS tsquery
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
    SELECT CASE WHEN web THEN websearch_to_tsquery('simple',q) || websearch_to_tsquery('russian',q) || websearch_to_tsquery('english',q)
                ELSE plainto_tsquery('simple',q) || plainto_tsquery('russian',q) || plainto_tsquery('english',q) END
           || CASE WHEN strpos(q,'mos.ru')>0 THEN plainto_tsquery('simple',replace(q,'mos.ru','мос.ру'))
                   ELSE ''::tsquery END
$$;
