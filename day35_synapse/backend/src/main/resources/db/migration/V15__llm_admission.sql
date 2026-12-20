CREATE TABLE llm_daily_budget (
    utc_day date PRIMARY KEY,
    charged_usd numeric NOT NULL CHECK (charged_usd >= 0)
);

CREATE TABLE llm_user_window (
    owner_id uuid PRIMARY KEY REFERENCES brain_users(id) ON DELETE CASCADE,
    expires_at timestamptz NOT NULL,
    requests integer NOT NULL CHECK (requests > 0)
);
