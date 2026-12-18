package brain.ai;

import static org.assertj.core.api.Assertions.assertThat;

import java.nio.file.Path;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;

// Optional, offline smoke check for the documented BGE-M3 export, not a quality benchmark.
@EnabledIfEnvironmentVariable(named = "BRAIN_TEST_MODEL_DIR", matches = ".+")
class LocalBgeRelatedTest {
    @Test void ranksRussianParaphrasesAboveLexicalDistractors() throws Exception {
        try (var bge = LocalBge.open(Path.of(System.getenv("BRAIN_TEST_MODEL_DIR")))) {
            var home = passage(bge, "Утепление дома: из комнат уходит тепло, зимой растут расходы на отопление.");
            double celebration = similarity(home, passage(bge,
                    "Детский сад возле дома проводит осенние утренники, родители готовят костюмы."));
            double flowers = similarity(home, passage(bge, "Во дворе дома высадили тюльпаны и покрасили скамейки."));
            for (String related : new String[]{
                    "В детском саду запланировали утепление наружных стен, чтобы дети не мёрзли зимой.",
                    "Задуть эковату в каркасные стены и перекрытия, чтобы сократить теплопотери.",
                    "Теплоизоляция фасада и чердака уменьшит теплопотери здания."}) {
                assertThat(similarity(home, passage(bge, related))).as(related)
                        .isGreaterThan(Math.max(celebration, flowers)).isGreaterThan(KnowledgeStore.RELATED_MIN_COSINE);
            }

            var locksmith = passage(bge, "Ключ от квартиры потерялся, пришлось вызвать слесаря для вскрытия двери.");
            double close = similarity(locksmith, passage(bge,
                    "Не могу попасть домой без отмычки: потребуется помощь мастера по замкам."));
            double homonym = similarity(locksmith, passage(bge,
                    "Из-под камней пробивается холодный ключ с чистой родниковой водой."));
            assertThat(close).isGreaterThan(KnowledgeStore.RELATED_MIN_COSINE);
            assertThat(homonym).isLessThan(KnowledgeStore.RELATED_MIN_COSINE);
        }
    }

    private static float[] passage(LocalBge bge, String text) {
        var vector = bge.embed(text);
        assertThat(vector).hasSize(1024);
        assertThat(similarity(vector, vector)).isBetween(0.99999, 1.00001);
        return vector;
    }

    // LocalBge outputs L2-normalized embeddings, so dot product is cosine similarity.
    private static double similarity(float[] a, float[] b) {
        double sum = 0;
        for (int i = 0; i < a.length; i++) sum += (double) a[i] * b[i];
        return sum;
    }
}
