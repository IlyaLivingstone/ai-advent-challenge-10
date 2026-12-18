package brain.ai;

import brain.Knowledge.Enrichment;
import brain.api.Citation;
import brain.api.Todo;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.DeserializationFeature;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.nio.charset.StandardCharsets;
import java.time.LocalDate;
import java.time.format.DateTimeParseException;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.UUID;
import java.util.regex.Pattern;

final class AiAnswers {
    private static final ObjectMapper JSON = new ObjectMapper();
    private static final Pattern ISO_DATE = Pattern.compile("(?<![\\p{L}\\p{N}])\\d{4}-\\d{2}-\\d{2}(?![\\p{L}\\p{N}])");
    private AiAnswers() {}

    static String json(Object value) {
        try { return JSON.writeValueAsString(value); }
        catch (JsonProcessingException e) { throw new AiFailure("Не удалось подготовить данные ИИ"); }
    }

    static JsonNode object(String value) {
        return object(value, 24_000);
    }

    static JsonNode object(String value, int maxChars) {
        if (value == null || value.length() > maxChars) throw malformed();
        try {
            var object = JSON.reader().with(DeserializationFeature.FAIL_ON_TRAILING_TOKENS)
                    .with(DeserializationFeature.FAIL_ON_READING_DUP_TREE_KEY).readTree(value);
            if (!object.isObject()) throw malformed();
            return object;
        } catch (JsonProcessingException e) { throw malformed(); }
    }

    static Enrichment enrichment(UUID noteId, String original, String value) {
        var root = object(value);
        var tags = new LinkedHashSet<String>();
        for (var entry : array(root, "tags", 12)) tags.add(text(entry, 40).toLowerCase(Locale.ROOT));
        var tasks = new ArrayList<Todo>();
        var taskTexts = new LinkedHashSet<String>();
        for (var entry : array(root, "tasks", 12)) {
            if (!entry.isObject()) throw malformed();
            String task = text(entry.path("text"), 300);
            if (!original.contains(task) || !taskTexts.add(task)) continue;
            var date = entry.path("dueDate");
            if (!date.isTextual() && !date.isNull() && !date.isMissingNode()) throw malformed();
            // Deliberately conservative: accept only an explicit ISO date in the same verbatim task.
            String due = date.isTextual() ? verifiedDate(task, date.textValue()) : null;
            UUID taskId = UUID.nameUUIDFromBytes((noteId + ":" + task).getBytes(StandardCharsets.UTF_8));
            tasks.add(new Todo(taskId, task, false, due));
        }
        var terms = new LinkedHashSet<String>();
        addSearchTerms(terms, root.path("associations"), 8);
        addSearchTerms(terms, root.path("alternativeQueries"), 4);
        var context = new LinkedHashSet<String>();
        addSearchTerms(context, root.path("contextTerms"), 4);
        var hints = context.stream().map(SearchQuery::normalize).map(t -> t.toLowerCase(Locale.ROOT))
                .filter(t -> !t.isBlank() && t.length() <= 120 && !terms.contains(t)).distinct().toList();
        return new Enrichment(text(root.path("title"), 160), text(root.path("summary"), 1500),
                List.copyOf(tags), text(root.path("category"), 80), List.copyOf(tasks), List.copyOf(terms), hints);
    }

    // Optional hints must not cause retries for an otherwise valid enrichment (including legacy replies).
    private static void addSearchTerms(LinkedHashSet<String> terms, JsonNode values, int limit) {
        if (!values.isArray()) return;
        int maxSize = terms.size() + limit;
        for (var entry : values) {
            if (!entry.isTextual()) continue;
            var term = entry.textValue().strip().toLowerCase(Locale.ROOT);
            if (term.isEmpty() || term.length() > 120 || term.codePoints().anyMatch(c ->
                    Character.isISOControl(c) || Character.getType(c) == Character.SURROGATE)) continue;
            terms.add(term);
            if (terms.size() == maxSize) break;
        }
    }

    static List<Citation> citations(String value, List<KnowledgeStore.Passage> sources) {
        var segments = array(object(value), "segments", 6);
        var result = new LinkedHashSet<Citation>();
        for (var item : segments) {
            var index = item.path("source");
            if (!index.isIntegralNumber() || !index.canConvertToInt()) throw malformed();
            int n = index.intValue();
            if (n < 1 || n > sources.size()) throw malformed();
            String quote = text(item.path("quote"), 600);
            var source = sources.get(n - 1);
            if (!source.text().contains(quote)) throw malformed();
            result.add(new Citation(source.id(), source.version(), source.title(), quote));
        }
        return List.copyOf(result);
    }

    private static String verifiedDate(String task, String candidate) {
        var matches = ISO_DATE.matcher(task);
        while (matches.find()) {
            if (matches.group().equals(candidate)) {
                try { return LocalDate.parse(candidate).toString(); }
                catch (DateTimeParseException e) { return null; }
            }
        }
        return null;
    }

    private static JsonNode array(JsonNode root, String field, int max) {
        var list = root.path(field);
        if (!list.isArray() || list.size() > max) throw malformed();
        return list;
    }

    private static String text(JsonNode node, int limit) {
        if (!node.isTextual()) throw malformed();
        var value = node.textValue().strip();
        if (value.isEmpty() || value.length() > limit || value.indexOf('\0') >= 0) throw malformed();
        return value;
    }

    private static AiFailure malformed() { return new AiFailure("ИИ вернул неподтверждённый или некорректный результат"); }
}
