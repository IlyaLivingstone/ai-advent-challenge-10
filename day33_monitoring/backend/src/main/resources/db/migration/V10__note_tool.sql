-- A note and its linked tasks are one draft, not separate tool executions.
ALTER TABLE llm_tool_execution
    DROP CONSTRAINT llm_tool_execution_tool_check,
    ADD CONSTRAINT llm_tool_execution_tool_check CHECK (
        tool IN ('search_notes','list_tasks','count_tasks','create_task','update_task','batch_tasks','create_note'));
