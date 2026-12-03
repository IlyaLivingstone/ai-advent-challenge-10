package com.ilyalivingstone.aiadvent.day23.embed;

import ai.onnxruntime.OnnxTensor;
import ai.onnxruntime.OrtEnvironment;
import ai.onnxruntime.OrtException;
import ai.onnxruntime.OrtSession;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;

import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Comparator;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * Эмбеддинги bge-m3 через ONNX Runtime (Java).
 *
 * <p>Модель — {@code BAAI/bge-m3} в ONNX-экспорте (Xenova/bge-m3): вход
 * {@code input_ids/attention_mask[/token_type_ids]}, выход {@code last_hidden_state}.
 * Плотный вектор bge-m3 — это CLS-токен (первый), L2-нормализованный
 * (pooling=cls, normalize=true в sentence-transformers).</p>
 *
 * <p>Батчи группируются по длине после сортировки, чтобы не гонять padding до
 * 512 токенов на коротких чанках; порядок результатов сохраняется. Перенесено
 * из {@code sufler-rc-robot}
 * ({@code ru.a3lab.sufler.search.embed.OnnxBgeM3Embedder}); убраны свойства
 * {@code sufler.*} и {@code SUFLER_EP}, путь модели задаётся явно.</p>
 */
public final class OnnxBgeM3Embedder implements Embedder {

    public static final int DEFAULT_MAX_TOKENS = 512;
    public static final int DEFAULT_BATCH = 8;
    public static final int DEFAULT_DIM = 1024;

    private final OrtEnvironment env;
    private final OrtSession session;
    private final UnigramTokenizer tokenizer;
    private final int maxTokens;
    private final int batchSize;
    private final String outputName;
    private final String inputIds;
    private final String attentionMask;
    private final String tokenTypeIds;
    private final int dim;
    private boolean closed;

    public OnnxBgeM3Embedder(Path modelFile, Path tokenizerJson, int maxTokens, int batchSize, int threads) {
        if (maxTokens < 8) {
            throw new IllegalArgumentException("maxTokens слишком мал: " + maxTokens);
        }
        this.maxTokens = maxTokens;
        this.batchSize = Math.max(1, batchSize);
        try {
            this.tokenizer = UnigramTokenizer.load(tokenizerJson);
            this.env = OrtEnvironment.getEnvironment();
            OrtSession.SessionOptions options = new OrtSession.SessionOptions();
            if (threads > 0) {
                options.setIntraOpNumThreads(threads);
            }
            options.setOptimizationLevel(OrtSession.SessionOptions.OptLevel.ALL_OPT);
            this.session = env.createSession(modelFile.toString(), options);
            Set<String> inputs = session.getInputNames();
            this.inputIds = pick(inputs, "input_ids");
            this.attentionMask = pick(inputs, "attention_mask");
            this.tokenTypeIds = inputs.contains("token_type_ids") ? "token_type_ids" : null;
            this.outputName = session.getOutputNames().iterator().next();
            this.dim = readDim(modelFile.toAbsolutePath().getParent());
        } catch (OrtException e) {
            throw new IllegalStateException("не удалось загрузить ONNX-модель " + modelFile + ": " + e.getMessage(), e);
        } catch (IOException e) {
            throw new UncheckedIOException("не удалось прочитать токенизатор " + tokenizerJson, e);
        }
    }

    /**
     * Открывает модель по пути из {@code EMBEDDING_MODEL_PATH}: каталог с
     * {@code tokenizer.json}/{@code config.json}/{@code *.onnx} либо сам ONNX-файл.
     */
    public static OnnxBgeM3Embedder open(Path modelPath, int maxTokens, int batchSize, int threads) {
        Path modelDir = resolveModelDir(modelPath);
        Path tokenizer = modelDir.resolve("tokenizer.json");
        if (!Files.isRegularFile(tokenizer)) {
            throw new IllegalArgumentException("нет tokenizer.json в каталоге модели " + modelDir);
        }
        return new OnnxBgeM3Embedder(resolveModel(modelPath), tokenizer, maxTokens, batchSize, threads);
    }

    /** Каталог модели: сам путь, если это каталог, иначе родитель ONNX-файла. */
    public static Path resolveModelDir(Path modelPath) {
        if (modelPath == null) {
            throw new IllegalArgumentException("путь модели не задан");
        }
        Path absolute = modelPath.toAbsolutePath().normalize();
        if (Files.isDirectory(absolute)) {
            return absolute;
        }
        if (Files.isRegularFile(absolute)) {
            Path parent = absolute.getParent();
            if (parent == null) {
                throw new IllegalArgumentException("не удалось определить каталог модели для " + modelPath);
            }
            return parent;
        }
        throw new IllegalArgumentException("нет каталога или файла модели: " + modelPath);
    }

    /** Ищет ONNX-файл модели: сначала quantized, потом обычный. */
    public static Path resolveModel(Path modelPath) {
        if (modelPath == null) {
            throw new IllegalArgumentException("путь модели не задан");
        }
        Path absolute = modelPath.toAbsolutePath().normalize();
        if (Files.isRegularFile(absolute)) {
            return absolute;
        }
        List<Path> candidates = List.of(
                absolute.resolve("model_quantized.onnx"),
                absolute.resolve("model_int8.onnx"),
                absolute.resolve("model.onnx"));
        for (Path candidate : candidates) {
            if (Files.isRegularFile(candidate)) {
                return candidate;
            }
        }
        throw new IllegalArgumentException("в " + absolute + " нет ONNX-модели "
                + "(ожидался model_quantized.onnx или model.onnx)");
    }

    /** Ищет локальную модель, если задан {@code EMBEDDING_MODEL_PATH}; иначе {@code null}. */
    public static Path modelPathFromEnv() {
        String value = System.getenv("EMBEDDING_MODEL_PATH");
        if (value == null || value.isBlank()) {
            return null;
        }
        return Path.of(value);
    }

    private static String pick(Set<String> names, String name) {
        if (!names.contains(name)) {
            throw new IllegalStateException("в ONNX-модели нет входа " + name + ", есть: " + names);
        }
        return name;
    }

    private static int readDim(Path dir) {
        Path config = dir.resolve("config.json");
        if (Files.isRegularFile(config)) {
            try {
                JsonNode node = new ObjectMapper().readTree(config.toFile());
                int hidden = node.path("hidden_size").asInt(0);
                if (hidden > 0) {
                    return hidden;
                }
            } catch (IOException ignored) {
                // ниже вернём значение из bge-m3 по умолчанию
            }
        }
        return DEFAULT_DIM;
    }

    @Override
    public String name() {
        return "bge-m3";
    }

    @Override
    public int dim() {
        return dim;
    }

    @Override
    public int maxTokens() {
        return maxTokens;
    }

    @Override
    public int batchSize() {
        return batchSize;
    }

    @Override
    public boolean exceedsMaxTokens(String text, int oldMaxTokens) {
        return tokenizer.encode(text, Integer.MAX_VALUE, false).length > oldMaxTokens;
    }

    @Override
    public float[] embed(String text) {
        return embedAll(List.of(text)).get(0);
    }

    @Override
    public List<float[]> embedAll(List<String> texts) {
        int n = texts.size();
        int[][] tokens = new int[n][];
        for (int i = 0; i < n; i++) {
            tokens[i] = tokenizer.encode(texts.get(i), maxTokens);
        }
        // сортировка по длине: короткие чанки не ждут padding до 512
        Integer[] order = new Integer[n];
        for (int i = 0; i < n; i++) {
            order[i] = i;
        }
        Arrays.sort(order, Comparator.comparingInt((Integer index) -> tokens[index].length));
        float[][] result = new float[n][];
        for (int start = 0; start < n; start += batchSize) {
            int end = Math.min(n, start + batchSize);
            List<int[]> batch = new ArrayList<>(end - start);
            for (int k = start; k < end; k++) {
                batch.add(tokens[order[k]]);
            }
            float[][] vectors = runBatch(batch);
            for (int k = 0; k < vectors.length; k++) {
                result[order[start + k]] = vectors[k];
            }
        }
        return Arrays.asList(result);
    }

    private float[][] runBatch(List<int[]> batch) {
        int size = batch.size();
        int maxLen = 0;
        for (int[] ids : batch) {
            maxLen = Math.max(maxLen, ids.length);
        }
        long[][] ids = new long[size][maxLen];
        long[][] mask = new long[size][maxLen];
        long[][] types = tokenTypeIds == null ? null : new long[size][maxLen];
        for (int i = 0; i < size; i++) {
            int[] row = batch.get(i);
            for (int j = 0; j < maxLen; j++) {
                if (j < row.length) {
                    ids[i][j] = row[j];
                    mask[i][j] = 1;
                } else {
                    ids[i][j] = tokenizer.padId();
                    mask[i][j] = 0;
                }
            }
        }
        Map<String, OnnxTensor> inputs = new HashMap<>();
        try (OrtSession.Result result = run(ids, mask, types, inputs)) {
            OnnxTensor output = (OnnxTensor) result.get(0);
            Object value = output.getValue();
            float[][] vectors = new float[size][];
            if (value instanceof float[][][] tokenLevel) {
                // [batch, seq, hidden] -> CLS (первый токен), как pooling=cls у bge-m3
                for (int i = 0; i < size; i++) {
                    vectors[i] = Vectors.l2(tokenLevel[i][0].clone());
                }
            } else if (value instanceof float[][] pooled) {
                for (int i = 0; i < size; i++) {
                    vectors[i] = Vectors.l2(pooled[i].clone());
                }
            } else {
                throw new IllegalStateException("неожиданный выход модели " + outputName + ": " + value.getClass());
            }
            return vectors;
        } catch (OrtException e) {
            throw new IllegalStateException("ошибка инференса ONNX: " + e.getMessage(), e);
        } finally {
            inputs.values().forEach(OnnxTensor::close);
        }
    }

    private OrtSession.Result run(long[][] ids, long[][] mask, long[][] types, Map<String, OnnxTensor> inputs)
            throws OrtException {
        inputs.put(inputIds, OnnxTensor.createTensor(env, ids));
        inputs.put(attentionMask, OnnxTensor.createTensor(env, mask));
        if (types != null) {
            inputs.put(tokenTypeIds, OnnxTensor.createTensor(env, types));
        }
        return session.run(inputs);
    }

    @Override
    public synchronized void close() {
        if (closed) {
            return;
        }
        closed = true;
        try {
            session.close();
        } catch (OrtException ignored) {
            // закрытие сессии не влияет на результат
        }
    }
}
