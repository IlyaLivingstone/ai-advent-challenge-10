package brain.server;

import brain.NoteRules;
import brain.api.NoteWrite;
import brain.api.Todo;
import java.time.LocalDate;
import java.time.format.DateTimeParseException;
import java.util.HashSet;
import java.util.List;
import java.util.UUID;

final class NoteValidation {
    static final long MAX_SAFE_INTEGER = 9_007_199_254_740_991L;
    private NoteValidation() {}

    static void counter(long value) {
        if (value < 0 || value > MAX_SAFE_INTEGER) throw ApiFailure.invalid();
    }

    static void write(NoteWrite body) {
        counter(body.baseVersion());
        if (!NoteRules.validText(body.text()) || !storable(body.text(), NoteRules.MAX_TEXT)
                || !storable(body.title(), 500) || !storable(body.category(), 200)
                || !tags(body.tags()) || !tasks(body.tasks())) throw ApiFailure.invalid();
    }

    static boolean storable(String text, int max) {
        if (text == null) return true;
        if (text.length() > max || text.indexOf(0) >= 0) return false;
        return text.codePoints().noneMatch(c -> c >= Character.MIN_SURROGATE && c <= Character.MAX_SURROGATE);
    }

    static boolean tags(List<String> tags) {
        return tags != null && tags.size() <= 100 && tags.stream().allMatch(t -> t != null && storable(t, 100));
    }

    static boolean tasks(List<Todo> tasks) {
        if (tasks == null || tasks.size() > 200) return false;
        var ids = new HashSet<UUID>();
        for (Todo t : tasks) {
            if (t == null || t.id() == null || !ids.add(t.id()) || t.text() == null || t.text().isBlank()
                    || !storable(t.text(), 2000) || t.done() == null) return false;
            if (t.dueDate() != null) {
                try {
                    if (!t.dueDate().matches("[0-9]{4}-[0-9]{2}-[0-9]{2}") || LocalDate.parse(t.dueDate()).getYear() == 0) return false;
                } catch (DateTimeParseException ex) { return false; }
            }
        }
        return true;
    }
}
