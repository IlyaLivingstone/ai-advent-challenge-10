// Generated from contract/openapi.json. Do not edit.
package brain.api;

import java.util.*;
import jakarta.validation.constraints.*;

public record AgentReply(
    @NotNull UUID threadId,
    @NotNull AgentStatus status,
    @NotNull String text,
    @NotNull List<AgentStep> steps,
    @NotNull List<Citation> citations,
    AgentProposal proposal,
    UserTask task,
    List<UserTask> tasks,
    Note note
) {
    public AgentReply(UUID threadId, AgentStatus status, String text, List<AgentStep> steps, List<Citation> citations, AgentProposal proposal, UserTask task) {
        this(threadId, status, text, steps, citations, proposal, task, null);
    }

    public AgentReply(UUID threadId, AgentStatus status, String text, List<AgentStep> steps, List<Citation> citations, AgentProposal proposal, UserTask task, List<UserTask> tasks) {
        this(threadId, status, text, steps, citations, proposal, task, tasks, null);
    }
}
