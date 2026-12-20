package brain.ai;

import com.fasterxml.jackson.core.JsonFactory;
import com.fasterxml.jackson.core.JsonParser;
import com.fasterxml.jackson.core.JsonToken;
import com.fasterxml.jackson.core.async.ByteArrayFeeder;
import com.fasterxml.jackson.databind.JsonNode;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.function.Consumer;
import java.util.regex.Pattern;

/** Publishes only completed, validated public paragraphs from the model's answer object. */
final class VerifiedAnswer implements AutoCloseable {
    private static final JsonFactory JSON = new JsonFactory();
    private static final Pattern REFERENCE = Pattern.compile(
            "(?iu)(?:\\b(?:https?://|www\\.|javascript:|data:)|[\\p{Alnum}+.-]+://|/api/|\\[[^\\]\\n]{0,200}\\]\\s*[:(\\[]|\\[\\s*\\d+(?:\\s*[,–-]\\s*\\d+)*\\s*\\]|"
                    + "\\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\\b|[<>{}]|```|[\\p{Cc}&&[^\\n\\t]])");
    private static final Pattern QUOTATION = Pattern.compile("«([^»\\n]+)»|“([^”\\n]+)”|\"([^\"\\n]+)\"");
    private static final int MAX_PARTS = 8;
    private static final int MAX_TEXT = 5_000;

    private final JsonParser parser;
    private final Consumer<String> delta;
    private final List<String> evidence;
    private final StringBuilder published = new StringBuilder();
    private int prefix;
    private int count;
    private boolean buffered;

    VerifiedAnswer(List<String> evidence, Consumer<String> delta) {
        this.evidence = evidence;
        this.delta = delta;
        try { parser = JSON.createNonBlockingByteArrayParser(); }
        catch (IOException invalid) { throw failure(); }
    }

    void accept(String fragment) {
        if (buffered || delta == null || fragment.isEmpty()) return;
        try {
            byte[] bytes = fragment.getBytes(StandardCharsets.UTF_8);
            ((ByteArrayFeeder) parser.getNonBlockingInputFeeder()).feedInput(bytes, 0, bytes.length);
            for (JsonToken token; (token = parser.nextToken()) != null && token != JsonToken.NOT_AVAILABLE;) {
                switch (prefix++) {
                    case 0 -> { if (token != JsonToken.START_OBJECT) throw failure(); }
                    case 1 -> { if (token != JsonToken.FIELD_NAME || !parser.currentName().equals("status")) buffered = true; }
                    case 2 -> { if (token != JsonToken.VALUE_STRING || !publicStatus(parser.getText())) buffered = true; }
                    case 3 -> { if (token != JsonToken.FIELD_NAME || !parser.currentName().equals("parts")) buffered = true; }
                    case 4 -> {
                        // Some providers collapse a single paragraph into a scalar. Validate the full
                        // envelope before publishing anything in this case, just like legacy text.
                        if (token == JsonToken.VALUE_STRING) buffered = true;
                        else if (token != JsonToken.START_ARRAY) throw failure();
                    }
                    case 5 -> {
                        if (token == JsonToken.VALUE_STRING) {
                            add(parser.getText());
                            prefix--; // More complete paragraphs can follow before END_ARRAY.
                        } else if (token != JsonToken.END_ARRAY) throw failure();
                    }
                    case 6 -> { if (token != JsonToken.END_OBJECT) throw failure(); }
                    default -> throw failure();
                }
                if (buffered) return;
            }
        } catch (IOException invalid) { throw failure(); }
    }

    String text(JsonNode answer) {
        var text = answer.get("text");
        var parts = answer.get("parts");
        if (answer.size() != 2 || (text == null) == (parts == null)) throw failure();
        if (text != null) {
            if (!text.isTextual()) throw failure();
            return verified(text.textValue());
        }
        if (parts.isTextual() && published.isEmpty()) return verified(parts.textValue());
        if (!parts.isArray() || parts.isEmpty() || parts.size() > MAX_PARTS) throw failure();
        var all = new ArrayList<String>();
        for (var part : parts) {
            if (!part.isTextual()) throw failure();
            all.add(verified(part.textValue()));
        }
        var joined = String.join("\n\n", all);
        if (joined.length() > MAX_TEXT || (!published.isEmpty() && !joined.contentEquals(published))) throw failure();
        return joined;
    }

    void sendIfBuffered(String text) {
        if (delta != null && published.isEmpty()) delta.accept(text);
    }

    boolean published() { return !published.isEmpty(); }

    private void add(String part) {
        part = verified(part);
        var fragment = published.isEmpty() ? part : "\n\n" + part;
        if (++count > MAX_PARTS || published.length() + fragment.length() > MAX_TEXT) throw failure();
        // Delivery may throw after publishing; never allow a replay once delivery starts.
        published.append(fragment);
        delta.accept(fragment);
    }

    private String verified(String text) {
        if (text.isBlank() || text.length() > MAX_TEXT || REFERENCE.matcher(text).find()
                || !StandardCharsets.UTF_8.newEncoder().canEncode(text)) throw rejected("unsafe_text");
        // Literal quotes need to occur verbatim in data already checked by the server (or in the user's own question).
        // Structured citations are not accepted from the model at all; the backend emits them independently.
        var quotes = QUOTATION.matcher(text);
        while (quotes.find()) {
            var value = quotes.group(1) != null ? quotes.group(1) : quotes.group(2) != null ? quotes.group(2) : quotes.group(3);
            if (evidence.stream().noneMatch(source -> source.contains(value))) throw rejected("unverified_quote");
        }
        return text;
    }

    static boolean publicStatus(String value) { return "ANSWER".equals(value) || "CLARIFY".equals(value); }

    @Override public void close() {
        try { parser.close(); }
        catch (IOException invalid) { throw failure(); }
    }

    private static AiFailure failure() { return rejected("envelope"); }
    private static AiFailure rejected(String reason) {
        System.getLogger(VerifiedAnswer.class.getName()).log(System.Logger.Level.WARNING, "answer_rejected reason=" + reason);
        return new AiFailure("Непроверенный фрагмент ответа агента");
    }
}
