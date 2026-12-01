package com.ilyalivingstone.aiadvent.day22.embed;

import com.ilyalivingstone.aiadvent.day22.retrieval.RetrieverFactory;
import org.junit.jupiter.api.Assumptions;
import org.junit.jupiter.api.Test;

import java.nio.file.Path;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

/**
 * Реальная bge-m3 проверяется только при заданном {@code EMBEDDING_MODEL_PATH};
 * иначе тест skip. Сеть не используется, модель не коммитится.
 */
class OnnxBgeM3EmbedderTest {

    @Test
    void embedsQueryWithLocalModelWhenConfigured() throws Exception {
        Path modelPath = OnnxBgeM3Embedder.modelPathFromEnv();
        Assumptions.assumeTrue(modelPath != null,
                "EMBEDDING_MODEL_PATH не задан — ONNX-тест пропущен");

        try (Embedder embedder = RetrieverFactory.embedder(
                RetrieverFactory.BGE_M3, modelPath, false)) {
            assertEquals("bge-m3", embedder.name());
            assertEquals(1024, embedder.dim());

            float[] first = embedder.embed("top-5 chunks and citations");
            assertEquals(1024, first.length);
            assertTrue(Vectors.finite(first));
            assertEquals(1.0, Vectors.norm(first), 1e-4, "вектор должен быть L2-нормализован");

            float[] second = embedder.embed("top-5 chunks and citations");
            assertEquals(1.0, Vectors.cosine(first, second), 1e-5,
                    "один и тот же текст должен давать один и тот же вектор");
        }
    }
}
