package com.ilyalivingstone.aiadvent.day21.embed;

import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.junit.jupiter.api.Assumptions.assumeTrue;

/**
 * Проверка реальной модели bge-m3 через {@code EMBEDDING_MODEL_PATH}.
 *
 * <p>Без переменной окружения (или без {@code tokenizer.json}/{@code *.onnx})
 * тесты корректно помечаются skipped; с моделью — выполняют инференс и
 * проверяют dim=1024, L2-норму, порядок батчей и лимит токенов.</p>
 */
class OnnxBgeM3EmbedderTest {

    private static OnnxBgeM3Embedder embedder;
    private static Path modelPath;

    @BeforeAll
    static void setUp() {
        modelPath = OnnxBgeM3Embedder.modelPathFromEnv();
        assumeTrue(modelPath != null, "EMBEDDING_MODEL_PATH не задан — ONNX-тесты пропущены");
        Path modelDir = OnnxBgeM3Embedder.resolveModelDir(modelPath);
        assumeTrue(Files.isRegularFile(modelDir.resolve("tokenizer.json")),
                "нет tokenizer.json в " + modelDir + " — ONNX-тесты пропущены");
        assumeTrue(Files.isRegularFile(OnnxBgeM3Embedder.resolveModel(modelPath)),
                "нет ONNX-файла модели — ONNX-тесты пропущены");
        embedder = OnnxBgeM3Embedder.open(modelPath, 512, 8, 0);
    }

    @AfterAll
    static void tearDown() {
        if (embedder != null) {
            embedder.close();
        }
    }

    @Test
    void defaultProfileMatchesContract() {
        assertEquals("bge-m3", embedder.name());
        assertEquals(1024, embedder.dim());
        assertEquals(512, embedder.maxTokens());
        assertEquals(8, embedder.batchSize());
    }

    @Test
    void vectorIsNormalizedAndHasExpectedDim() {
        float[] vector = embedder.embed("обновление статуса журнала RC_F");
        assertEquals(1024, vector.length);
        assertEquals(1.0, Vectors.norm(vector), 1e-3);
        assertTrue(Vectors.finite(vector));
    }

    @Test
    void similarSentencesAreCloserThanUnrelated() {
        float[] query = embedder.embed("кто обновляет статус журнала RC_F");
        float[] related = embedder.embed("Сервис ведения журнала обновляет статус записи RC_F в базе");
        float[] unrelated = embedder.embed("Настройка SFTP-подключения и каталогов обмена файлами");
        double relatedScore = Vectors.cosine(query, related);
        double unrelatedScore = Vectors.cosine(query, unrelated);
        assertTrue(relatedScore > unrelatedScore + 0.05,
                "related=" + relatedScore + " unrelated=" + unrelatedScore);
    }

    @Test
    void batchingPreservesOrder() {
        List<String> texts = List.of("первый текст", "второй текст про крипто", "третий");
        List<float[]> batch = embedder.embedAll(texts);
        assertEquals(3, batch.size());
        float[] single = embedder.embed("второй текст про крипто");
        assertEquals(1.0, Vectors.cosine(batch.get(1), single), 2e-2);
        assertNotNull(batch.get(0));
    }

    @Test
    void tokenLimitCheckUsesRealTokenizer() {
        assertFalse(embedder.exceedsMaxTokens("короткий текст", 512));
        assertTrue(embedder.exceedsMaxTokens("repeat ".repeat(2000), 512));
    }

    @Test
    void determinismForSameInput() {
        float[] first = embedder.embed("детерминированный вектор");
        float[] second = embedder.embed("детерминированный вектор");
        assertEquals(1.0, Vectors.cosine(first, second), 1e-6);
    }
}
