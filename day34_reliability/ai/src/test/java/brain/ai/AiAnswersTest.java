package brain.ai;

import static org.assertj.core.api.Assertions.*;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.junit.jupiter.api.io.TempDir;

class AiAnswersTest {
    @Test void dueDateMustBeExplicitAndTaskVerbatim() {
        var note = UUID.randomUUID();
        var input = "Позвонить завтра. Написать 2026-04-04. Отправить 2026-02-31.";
        var answer = """
                {"title":"План","summary":"Три действия","tags":["План","план"],"category":"Работа","tasks":[
                  {"text":"Позвонить завтра","dueDate":"2026-04-02"},
                  {"text":"Написать 2026-04-04","dueDate":"2026-04-04"},
                  {"text":"Отправить 2026-02-31","dueDate":"2026-02-31"},
                  {"text":"Несуществующая задача","dueDate":null}]}
                """;
        var result = AiAnswers.enrichment(note, input, answer);
        assertThat(result.tags()).containsExactly("план");
        assertThat(result.tasks()).extracting(t -> t.dueDate()).containsExactly(null, "2026-04-04", null);
        assertThat(result).isEqualTo(AiAnswers.enrichment(note, input, answer));
    }

    @Test void citationsCannotInventAQuoteOrSource() {
        var p = new KnowledgeStore.Passage(UUID.randomUUID(), 3L, "Тест", "Факт из заметки.", 0.1);
        assertThat(AiAnswers.citations("""
                {"segments":[{"source":1,"quote":"Факт из заметки."}]}
                """, List.of(p))).singleElement().satisfies(c -> {
            assertThat(c.id()).isEqualTo(p.id());
            assertThat(c.version()).isEqualTo(3L);
        });
        for (String bogus : List.of("{}", "{\"segments\":[],\"segments\":[]}", "{\"segments\":[]}{}",
                "{\"segments\":[{\"source\":2,\"quote\":\"Факт\"}]}",
                "{\"segments\":[{\"source\":1,\"quote\":\"Выдумка\"}]}")) {
            assertThatThrownBy(() -> AiAnswers.citations(bogus, List.of(p))).isInstanceOf(AiFailure.class);
        }
    }

    @Test void chunksAreVerbatimAndSurrogateSafe() {
        var text = "я".repeat(799) + "🧠" + " заметка".repeat(190);
        var chunks = SecondBrainKnowledge.split(text);
        assertThat(chunks).hasSizeGreaterThan(1).allSatisfy(c -> {
            assertThat(text).contains(c);
            assertThat(Character.isLowSurrogate(c.charAt(0))).isFalse();
            assertThat(Character.isHighSurrogate(c.charAt(c.length() - 1))).isFalse();
        });
    }

    @Test void normalizesOnlyCls() {
        var tokens = new float[3][1024];
        tokens[0][0] = 4;
        tokens[0][1] = 3;
        tokens[1][0] = -4;
        tokens[2][2] = 100;
        var vector = LocalBge.pool(tokens);
        assertThat(vector).hasSize(1024);
        assertThat(vector[0]).isCloseTo(0.8f, within(0.001f));
        assertThat(vector[1]).isCloseTo(0.6f, within(0.001f));
        assertThat(vector[2]).isZero();
    }

    @Test void rejectsOldDimensionsAndInvalidCls() {
        assertThatIllegalArgumentException().isThrownBy(() -> LocalBge.pool(new float[1][384]));
        var tokens = new float[1][1024];
        assertThatIllegalArgumentException().isThrownBy(() -> LocalBge.pool(tokens));
        tokens[0][0] = Float.NaN;
        assertThatIllegalArgumentException().isThrownBy(() -> LocalBge.pool(tokens));
    }

    @Test void mismatchedArtifactsFallBackBeforeNativeLoading(@TempDir Path dir) throws IOException {
        Files.writeString(dir.resolve("model.onnx"), "wrong model");
        Files.writeString(dir.resolve("tokenizer.json"), "{}");
        assertThatThrownBy(() -> LocalBge.open(dir)).isInstanceOf(IOException.class)
                .hasMessage("Unexpected BGE-M3 artifact");
        assertThat(LocalBge.load(dir.toString()).embed("стройка")).isNull();
    }

    @Test @EnabledIfEnvironmentVariable(named = "BRAIN_TEST_MODEL_DIR", matches = ".+")
    void realMultilingualModelDiscriminatesSyntheticText() throws Exception {
        try (var model = LocalBge.open(Path.of(System.getenv("BRAIN_TEST_MODEL_DIR")))) {
            var query = model.embed("столица Франции Париж");
            var match = model.embed("Paris is the capital city of France.");
            var other = model.embed("Fish swim in the ocean and feed on plankton.");
            assertThat(query).hasSize(1024);
            assertThat(dot(query, query)).isCloseTo(1, within(0.001));
            assertThat(dot(query, match)).isGreaterThan(dot(query, other));
            assertThat(model.embed("длинная заметка ".repeat(900))).hasSize(1024);
        }
    }

    private static double dot(float[] a, float[] b) {
        double sum = 0;
        for (int i = 0; i < a.length; i++) sum += a[i] * b[i];
        return sum;
    }
}
