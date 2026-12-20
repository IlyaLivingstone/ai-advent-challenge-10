package brain.server;

import brain.api.AgentDecision;
import brain.api.AgentDecisionRequest;
import brain.api.AgentNoteEdit;
import com.fasterxml.jackson.core.JsonParser;
import com.fasterxml.jackson.core.JsonToken;
import com.fasterxml.jackson.databind.DeserializationContext;
import com.fasterxml.jackson.databind.JsonDeserializer;
import com.fasterxml.jackson.databind.JsonMappingException;
import java.io.IOException;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import org.springframework.boot.jackson.JsonComponent;

/** A write decision is explicit: no enum ordinal coercion, duplicate keys, or task fields. */
@JsonComponent
class AgentDecisionJson extends JsonDeserializer<AgentDecisionRequest> {
    @Override public AgentDecisionRequest deserialize(JsonParser input, DeserializationContext context) throws IOException {
        if (!input.hasToken(JsonToken.START_OBJECT)) throw invalid(input);
        UUID thread = null, proposal = null;
        AgentDecision decision = null;
        List<UUID> selected = null;
        AgentNoteEdit edit = null;
        while (input.nextToken() != JsonToken.END_OBJECT) {
            if (!input.hasToken(JsonToken.FIELD_NAME)) throw invalid(input);
            String field = input.currentName();
            var token = input.nextToken();
            try {
                if (field.equals("noteEdit")) {
                    if (edit != null || token != JsonToken.START_OBJECT) throw invalid(input);
                    edit = noteEdit(input);
                    continue;
                }
                if (field.equals("selectedTaskIds")) {
                    if (selected != null || token != JsonToken.START_ARRAY) throw invalid(input);
                    selected = new ArrayList<>();
                    while (input.nextToken() != JsonToken.END_ARRAY) {
                        if (!input.hasToken(JsonToken.VALUE_STRING) || selected.size() >= 10) throw invalid(input);
                        var id = uuid(input.getText());
                        if (selected.contains(id)) throw invalid(input);
                        selected.add(id);
                    }
                    continue;
                }
                if (token != JsonToken.VALUE_STRING) throw invalid(input);
                String value = input.getText();
                switch (field) {
                    case "threadId" -> { if (thread != null) throw invalid(input); thread = uuid(value); }
                    case "proposalId" -> { if (proposal != null) throw invalid(input); proposal = uuid(value); }
                    case "decision" -> { if (decision != null) throw invalid(input); decision = AgentDecision.valueOf(value); }
                    default -> throw invalid(input);
                }
            } catch (IllegalArgumentException ex) { throw invalid(input); }
        }
        if (thread == null || proposal == null || decision == null) throw invalid(input);
        if (edit != null && (decision != AgentDecision.CONFIRM || selected == null
                || edit.taskTitles().size() != selected.size())) throw invalid(input);
        if (edit == null && selected != null && selected.isEmpty()) throw invalid(input);
        return new AgentDecisionRequest(thread, proposal, decision, selected, edit);
    }

    private static AgentNoteEdit noteEdit(JsonParser input) throws IOException {
        String title = null, text = null;
        List<String> titles = null;
        while (input.nextToken() != JsonToken.END_OBJECT) {
            if (!input.hasToken(JsonToken.FIELD_NAME)) throw invalid(input);
            String field = input.currentName();
            var token = input.nextToken();
            if (field.equals("title") && title == null && token == JsonToken.VALUE_STRING) title = input.getText();
            else if (field.equals("text") && text == null && token == JsonToken.VALUE_STRING) text = input.getText();
            else if (field.equals("taskTitles") && titles == null && token == JsonToken.START_ARRAY) {
                titles = new ArrayList<>();
                while (input.nextToken() != JsonToken.END_ARRAY) {
                    if (titles.size() >= 10 || !input.hasToken(JsonToken.VALUE_STRING)) throw invalid(input);
                    titles.add(input.getText());
                }
            } else throw invalid(input);
        }
        if (title == null || text == null || titles == null) throw invalid(input);
        return new AgentNoteEdit(title, text, titles);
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
