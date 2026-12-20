-- V6/V7 attempts and older writers have no size measurements. Store only a complete numeric pair and a fixed unit/source.
ALTER TABLE llm_attempt
    ADD COLUMN size_limit_kind varchar(16),
    ADD COLUMN observed_size bigint,
    ADD COLUMN size_limit bigint,
    ADD CONSTRAINT llm_attempt_size_limit_check CHECK (
        (size_limit_kind IS NULL AND observed_size IS NULL AND size_limit IS NULL)
        OR (error_detail IS NOT DISTINCT FROM 'response_too_large'
            AND size_limit_kind IS NOT NULL AND size_limit_kind IN ('stream_bytes', 'event_chars', 'body_bytes', 'body_chars')
            AND size_limit IS NOT NULL AND size_limit > 0
            AND observed_size IS NOT NULL AND observed_size > size_limit)
    );
