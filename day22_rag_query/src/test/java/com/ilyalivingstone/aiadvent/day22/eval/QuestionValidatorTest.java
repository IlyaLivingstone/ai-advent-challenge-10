package com.ilyalivingstone.aiadvent.day22.eval;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.nio.file.Files;
import java.nio.file.Path;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

class QuestionValidatorTest {

    @Test
    void validatesSyntheticFixtureAgainstCommittedChunks() throws Exception {
        QuestionSet set = QuestionSet.load(Path.of("testdata", "synthetic", "questions.synthetic.json"));
        assertEquals(3, set.size());
        assertEquals("fixture", set.defaultIndex());
        QuestionValidator.Result result = QuestionValidator.validate(set, 3,
                Path.of("testdata", "synthetic", "chunks.jsonl"), "fixture");
        assertEquals(3, result.questions());
        assertEquals(3, result.goldChunks());
        assertTrue(result.notes().stream().anyMatch(note -> note.contains("chunks OK")));
    }

    @Test
    void rejectsWrongQuestionCount() throws Exception {
        QuestionSet set = QuestionSet.load(Path.of("testdata", "synthetic", "questions.synthetic.json"));
        assertThrows(IllegalArgumentException.class,
                () -> QuestionValidator.validate(set, 10, null, null));
    }

    @Test
    void rejectsGoldChunkMissingFromChunksFile(@TempDir Path temp) throws Exception {
        Path chunks = temp.resolve("chunks.jsonl");
        Files.writeString(chunks, "");
        QuestionSet set = QuestionSet.load(Path.of("testdata", "synthetic", "questions.synthetic.json"));
        assertThrows(IllegalArgumentException.class,
                () -> QuestionValidator.validate(set, 3, chunks, "fixture"));
    }

    @Test
    void rejectsMissingIndexKey(@TempDir Path temp) throws Exception {
        Path chunks = Path.of("testdata", "synthetic", "chunks.jsonl");
        QuestionSet set = QuestionSet.load(Path.of("testdata", "synthetic", "questions.synthetic.json"));
        assertThrows(IllegalArgumentException.class,
                () -> QuestionValidator.validate(set, 3, chunks, null));
    }
}
