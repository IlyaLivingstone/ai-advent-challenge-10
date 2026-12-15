package brain.server;

import brain.api.NoteWrite;
import brain.api.Todo;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.*;

class NoteValidationTest {
    @Test void rejectsInvalidContentAndCounters() {
        assertThrows(ApiFailure.class, () -> NoteValidation.counter(-1));
        assertThrows(ApiFailure.class, () -> NoteValidation.counter(9_007_199_254_740_992L));
        assertThrows(ApiFailure.class, () -> NoteValidation.write(write(" \n", List.of())));
        assertThrows(ApiFailure.class, () -> NoteValidation.write(write("ok\u0000", List.of())));
        assertThrows(ApiFailure.class, () -> NoteValidation.write(write("🌍".repeat(25_001), List.of())));
        assertDoesNotThrow(() -> NoteValidation.write(write("🌍".repeat(25_000), List.of())));
    }

    @Test void validatesTaskIdsAndCalendarDates() {
        var id = UUID.randomUUID();
        var todo = new Todo(id, "task", false, "2028-02-29");
        assertTrue(NoteValidation.tasks(List.of(todo)));
        assertFalse(NoteValidation.tasks(List.of(todo, todo)));
        assertFalse(NoteValidation.tasks(List.of(new Todo(id, "task", false, "2027-02-29"))));
        assertFalse(NoteValidation.tasks(List.of(new Todo(id, "task", null, "2028-02-29"))));
        var bad = new ArrayList<Todo>();
        bad.add(null);
        assertFalse(NoteValidation.tasks(bad));
    }

    @Test void tokensHaveFixedFormatAndDistinctHashes() {
        var one = Credentials.token();
        var two = Credentials.token();
        assertTrue(Credentials.tokenShape(one));
        assertTrue(Credentials.tokenShape(two));
        assertFalse(Credentials.tokenShape(one + "="));
        assertFalse(Credentials.tokenShape(null));
        assertFalse(java.util.Arrays.equals(Credentials.hash(one), Credentials.hash(two)));
        assertEquals(43, Credentials.passwordInput("🌍".repeat(1024)).length());
    }

    private static NoteWrite write(String text, List<Todo> tasks) {
        return new NoteWrite(0L, text, null, List.of(), null, false, false, false, tasks);
    }
}
