CREATE TABLE llm_attempt (
    request_id uuid PRIMARY KEY,
    call_id uuid NOT NULL,
    turn_id uuid,
    retry_count integer NOT NULL CHECK (retry_count >= 0),
    started_at timestamptz NOT NULL,
    finished_at timestamptz NOT NULL,
    duration_ms bigint NOT NULL CHECK (duration_ms >= 0),
    model varchar(80) NOT NULL,
    operation varchar(20) NOT NULL CHECK (operation IN ('agent_intent','agent_chat','rag_answer','note_enrich')),
    status varchar(12) NOT NULL CHECK (status IN ('success','error','cancelled')),
    http_status integer,
    error_type varchar(24) CHECK (error_type IN ('http_429','http_5xx','http_4xx','http_other','timeout',
                                                'transport','invalid_response','refused','other')),
    input_tokens bigint CHECK (input_tokens >= 0),
    output_tokens bigint CHECK (output_tokens >= 0),
    cache_hit_tokens bigint CHECK (cache_hit_tokens >= 0),
    cache_miss_tokens bigint CHECK (cache_miss_tokens >= 0),
    cost_usd numeric CHECK (cost_usd >= 0),
    tariff_version varchar(80),
    UNIQUE (call_id, retry_count),
    CHECK ((status = 'error') = (error_type IS NOT NULL)),
    CHECK ((cost_usd IS NOT NULL) = (tariff_version IS NOT NULL))
);
CREATE INDEX llm_attempt_time_idx ON llm_attempt(started_at);
CREATE INDEX llm_attempt_turn_idx ON llm_attempt(turn_id, started_at) WHERE turn_id IS NOT NULL;

CREATE TABLE llm_tool_execution (
    execution_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    request_id uuid NOT NULL REFERENCES llm_attempt(request_id) ON DELETE CASCADE,
    turn_id uuid,
    finished_at timestamptz NOT NULL,
    tool varchar(20) NOT NULL CHECK (tool IN ('search_notes','list_tasks','count_tasks','create_task','update_task')),
    status varchar(12) NOT NULL CHECK (status IN ('success','error'))
);
CREATE INDEX llm_tool_request_idx ON llm_tool_execution(request_id);
