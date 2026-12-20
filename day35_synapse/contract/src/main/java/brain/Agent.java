package brain;

import brain.api.AgentStatus;
import java.time.LocalDate;
import java.util.List;

/** AI orchestrates tool calls. The backend binds Tools to one authenticated turn. */
public interface Agent {
    record Message(String role, String content) {}
    record Result(AgentStatus status, String text) {}

    @FunctionalInterface
    interface Tools {
        /** Untrusted JSON arguments from the model. Returns a JSON result, including on tool failure. */
        String call(String name, String arguments);

        /** The server also enforces this policy when dispatching calls. */
        default boolean readOnly() { return false; }
        default boolean cancelled() { return Thread.currentThread().isInterrupted(); }
        /** Only verified public response text, never raw model/tool JSON. */
        default void delta(String text) {}
        /** The generator returned HTTP 200 to a request containing the accumulated tool results. */
        default void contextDispatched() {}
    }

    Result run(List<Message> history, String question, LocalDate today, Tools tools);
}
