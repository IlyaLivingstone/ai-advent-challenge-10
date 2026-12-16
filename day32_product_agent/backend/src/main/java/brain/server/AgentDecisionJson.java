package brain.server;

import brain.api.AgentDecision;
import brain.api.AgentDecisionRequest;
import com.fasterxml.jackson.core.JsonParser;
import com.fasterxml.jackson.core.JsonToken;
import com.fasterxml.jackson.databind.DeserializationContext;
import com.fasterxml.jackson.databind.JsonDeserializer;
import com.fasterxml.jackson.databind.JsonMappingException;
import java.io.IOException;
import java.util.UUID;
import org.springframework.boot.jackson.JsonComponent;

/** A write decision is explicit: no enum ordinal coercion, duplicate keys, or task fields. */
@JsonComponent
class AgentDecisionJson extends JsonDeserializer<AgentDecisionRequest> {
    @Override public AgentDecisionRequest deserialize(JsonParser input, DeserializationContext context) throws IOException {
        if (!input.hasToken(JsonToken.START_OBJECT)) throw invalid(input);
        UUID thread = null, proposal = null;
        AgentDecision decision = null;
        while (input.nextToken() != JsonToken.END_OBJECT) {
            if (!input.hasToken(JsonToken.FIELD_NAME)) throw invalid(input);
            String field = input.currentName();
            if (input.nextToken() != JsonToken.VALUE_STRING) throw invalid(input);
            String value = input.getText();
            try {
                switch (field) {
                    case "threadId" -> { if (thread != null) throw invalid(input); thread = uuid(value); }
                    case "proposalId" -> { if (proposal != null) throw invalid(input); proposal = uuid(value); }
                    case "decision" -> { if (decision != null) throw invalid(input); decision = AgentDecision.valueOf(value); }
                    default -> throw invalid(input);
                }
            } catch (IllegalArgumentException ex) { throw invalid(input); }
        }
        if (thread == null || proposal == null || decision == null) throw invalid(input);
        return new AgentDecisionRequest(thread, proposal, decision);
    }

    private static UUID uuid(String value) {
        var id = UUID.fromString(value);
        if (!id.toString().equalsIgnoreCase(value)) throw new IllegalArgumentException();
        return id;
    }

    private static JsonMappingException invalid(JsonParser input) {
        return JsonMappingException.from(input, "Invalid agent decision");
    }
}
