-- A snapshot is one provider response. Currency absence is unknown, never zero.
-- Isolate histories across API key changes: the provider returns no account ID.
CREATE TABLE deepseek_balance (
    credential_hash bytea NOT NULL CHECK (octet_length(credential_hash) = 32),
    observed_at timestamptz NOT NULL,
    usd numeric,
    cny numeric,
    PRIMARY KEY (credential_hash, observed_at),
    CHECK (usd IS NOT NULL OR cny IS NOT NULL)
);
CREATE INDEX deepseek_balance_expiry ON deepseek_balance (observed_at);
