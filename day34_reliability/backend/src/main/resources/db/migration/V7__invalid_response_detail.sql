-- V6 attempts have no diagnostic detail. Never persist free-form provider or exception text.
ALTER TABLE llm_attempt ADD COLUMN error_detail varchar(32)
    CONSTRAINT llm_attempt_error_detail_check CHECK (error_detail IS NULL OR (
        error_type IS NOT DISTINCT FROM 'invalid_response' AND error_detail IN (
            'invalid_json', 'invalid_utf8', 'invalid_response_structure', 'invalid_finish_reason',
            'invalid_tool_call', 'incomplete_stream', 'response_too_large', 'invalid_answer'
        )
    ));

CREATE INDEX llm_attempt_invalid_response_idx ON llm_attempt (started_at DESC, request_id DESC)
    WHERE error_type = 'invalid_response';
CREATE INDEX llm_tool_success_turn_idx ON llm_tool_execution (turn_id, finished_at DESC, execution_id DESC)
    WHERE status = 'success';
