package brain.ai;

import static org.assertj.core.api.Assertions.assertThat;

import java.nio.file.Path;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;

// Optional, offline smoke check for the documented multilingual-e5-small export, not a quality benchmark.
@EnabledIfEnvironmentVariable(named = "BRAIN_TEST_E5_MODEL_DIR", matches = ".+")
class LocalE5RelatedTest {
    @Test void ranksRussianParaphrasesAboveLexicalDistractors() throws Exception {
        try (var e5 = LocalE5.open(Path.of(System.getenv("BRAIN_TEST_E5_MODEL_DIR")))) {
            var home = passage(e5, "Утепление дома: из комнат уходит тепло, зимой растут расходы на отопление.");
            double celebration = similarity(home, passage(e5,
                    "Детский сад возле дома проводит осенние утренники, родители готовят костюмы."));
            double flowers = similarity(home, passage(e5, "Во дворе дома высадили тюльпаны и покрасили скамейки."));
            for (String related : new String[]{
                    "В детском саду запланировали утепление наружных стен, чтобы дети не мёрзли зимой.",
                    "Задуть эковату в каркасные стены и перекрытия, чтобы сократить теплопотери.",
                    "Теплоизоляция фасада и чердака уменьшит теплопотери здания."}) {
                assertThat(similarity(home, passage(e5, related))).as(related)
                        .isGreaterThan(Math.max(celebration, flowers));
            }

            var locksmith = passage(e5, "Ключ от квартиры потерялся, пришлось вызвать слесаря для вскрытия двери.");
            double close = similarity(locksmith, passage(e5,
                    "Не могу попасть домой без отмычки: потребуется помощь мастера по замкам."));
            double homonym = similarity(locksmith, passage(e5,
                    "Из-под камней пробивается холодный ключ с чистой родниковой водой."));
            assertThat(close).isGreaterThan(homonym);
        }
    }

    private static float[] passage(LocalE5 e5, String text) {
        var vector = e5.embed("passage: " + text);
        assertThat(vector).hasSize(384);
        assertThat(similarity(vector, vector)).isBetween(0.99999, 1.00001);
        return vector;
    }

    // LocalE5 outputs L2-normalized embeddings, so dot product is cosine similarity.
    private static double similarity(float[] a, float[] b) {
        double sum = 0;
        for (int i = 0; i < a.length; i++) sum += (double) a[i] * b[i];
        return sum;
    }
}
