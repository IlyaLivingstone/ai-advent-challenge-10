-- Expand only the tool allow-list; a group counts as one preparation, not N writes.
ALTER TABLE llm_tool_execution
    DROP CONSTRAINT llm_tool_execution_tool_check,
    ADD CONSTRAINT llm_tool_execution_tool_check CHECK (
        tool IN ('search_notes','list_tasks','count_tasks','create_task','update_task','batch_tasks'));
