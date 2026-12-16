CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE brain_users (
    id uuid PRIMARY KEY,
    email text NOT NULL UNIQUE,
    password_hash text NOT NULL,
    cursor bigint NOT NULL DEFAULT 0 CHECK (cursor BETWEEN 0 AND 9007199254740991)
);

CREATE TABLE brain_sessions (
    refresh_hash bytea PRIMARY KEY,
    access_hash bytea NOT NULL UNIQUE,
    owner_id uuid NOT NULL REFERENCES brain_users(id) ON DELETE CASCADE,
    client text NOT NULL CHECK (client IN ('web', 'android')),
    access_until timestamptz NOT NULL,
    refresh_until timestamptz NOT NULL
);
CREATE INDEX brain_sessions_expiry ON brain_sessions (refresh_until);

CREATE TABLE notes (
    id uuid PRIMARY KEY,
    owner_id uuid NOT NULL REFERENCES brain_users(id) ON DELETE CASCADE,
    version bigint NOT NULL CHECK (version BETWEEN 1 AND 9007199254740991),
    cursor bigint NOT NULL CHECK (cursor BETWEEN 1 AND 9007199254740991),
    text text NOT NULL,
    title text,
    tags text[] NOT NULL DEFAULT '{}',
    category text,
    private_note boolean NOT NULL,
    archived boolean NOT NULL,
    favorite boolean NOT NULL,
    tasks jsonb NOT NULL DEFAULT '[]',
    summary text,
    status text NOT NULL CHECK (status IN ('PENDING','PROCESSING','READY','FAILED','PRIVATE')),
    failure text,
    created_at timestamptz NOT NULL,
    updated_at timestamptz NOT NULL,
    deleted boolean NOT NULL DEFAULT false,
    UNIQUE (owner_id, id),
    UNIQUE (owner_id, cursor)
);

CREATE TABLE note_requests (
    owner_id uuid NOT NULL REFERENCES brain_users(id) ON DELETE CASCADE,
    request_id uuid NOT NULL,
    note_id uuid NOT NULL,
    operation text NOT NULL,
    fingerprint bytea,
    PRIMARY KEY (owner_id, request_id),
    FOREIGN KEY (owner_id, note_id) REFERENCES notes(owner_id, id) ON DELETE CASCADE
);
CREATE INDEX note_requests_note ON note_requests (owner_id, note_id);

CREATE TABLE note_jobs (
    owner_id uuid NOT NULL,
    note_id uuid NOT NULL,
    version bigint NOT NULL,
    run_token uuid,
    available_at timestamptz NOT NULL DEFAULT now(),
    attempts integer NOT NULL DEFAULT 0,
    PRIMARY KEY (owner_id, note_id),
    FOREIGN KEY (owner_id, note_id) REFERENCES notes(owner_id, id) ON DELETE CASCADE
);
CREATE INDEX note_jobs_ready ON note_jobs (available_at, owner_id, note_id);
