CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE brain_chunks (
    owner_id uuid NOT NULL,
    note_id uuid NOT NULL,
    version bigint NOT NULL,
    ordinal integer NOT NULL,
    passage text NOT NULL,
    embedding vector(384),
    lexemes tsvector GENERATED ALWAYS AS (
        to_tsvector('simple'::regconfig, passage) ||
        to_tsvector('russian'::regconfig, passage) ||
        to_tsvector('english'::regconfig, passage)
    ) STORED,
    PRIMARY KEY (owner_id, note_id, ordinal)
);
CREATE INDEX brain_chunks_fts ON brain_chunks USING gin (lexemes);

CREATE TABLE brain_threads (
    owner_id uuid NOT NULL,
    thread_id uuid NOT NULL,
    PRIMARY KEY (owner_id, thread_id)
);
CREATE TABLE brain_thread_notes (
    owner_id uuid NOT NULL,
    thread_id uuid NOT NULL,
    note_id uuid NOT NULL,
    version bigint NOT NULL,
    PRIMARY KEY (owner_id, thread_id, note_id, version),
    FOREIGN KEY (owner_id, thread_id) REFERENCES brain_threads ON DELETE CASCADE
);
CREATE INDEX brain_thread_notes_note ON brain_thread_notes (owner_id, note_id, thread_id);
CREATE TABLE brain_turns (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    owner_id uuid NOT NULL,
    thread_id uuid NOT NULL,
    question text NOT NULL,
    answer text NOT NULL,
    citations jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    FOREIGN KEY (owner_id, thread_id) REFERENCES brain_threads ON DELETE CASCADE
);
CREATE INDEX brain_turns_thread ON brain_turns (owner_id, thread_id, id DESC);
