package brain.ai;

import ai.djl.huggingface.tokenizers.HuggingFaceTokenizer;
import ai.onnxruntime.OnnxTensor;
import ai.onnxruntime.OrtEnvironment;
import ai.onnxruntime.OrtException;
import ai.onnxruntime.OrtSession;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.HashMap;
import java.util.Map;
import org.slf4j.LoggerFactory;

/** No model download here; supply a local multilingual-e5-small XLM-R export. */
final class LocalE5 implements AutoCloseable, Embeddings {
    static final int SIZE = 384;
    private final OrtEnvironment environment;
    private final OrtSession session;
    private final HuggingFaceTokenizer tokenizer;

    private LocalE5(Path directory) throws OrtException, IOException {
        tokenizer = HuggingFaceTokenizer.newInstance(directory.resolve("tokenizer.json"),
                Map.of("truncation", "true", "maxLength", "512", "padding", "false"));
        try (var options = new OrtSession.SessionOptions()) {
            environment = OrtEnvironment.getEnvironment();
            options.setIntraOpNumThreads(2);
            session = environment.createSession(directory.resolve("model.onnx").toString(), options);
        } catch (OrtException | RuntimeException | LinkageError e) {
            tokenizer.close();
            throw e;
        }
    }

    static LocalE5 open(Path directory) throws IOException, OrtException {
        return new LocalE5(directory);
    }

    static Embeddings load(String directory) {
        if (directory.isBlank()) return value -> null;
        try {
            var dir = Path.of(directory);
            if (Files.isRegularFile(dir.resolve("model.onnx")) && Files.isRegularFile(dir.resolve("tokenizer.json"))) {
                return open(dir);
            }
        } catch (IOException | OrtException | RuntimeException | LinkageError e) {
            // No path or model-provider exceptions in the logs.
        }
        LoggerFactory.getLogger(LocalE5.class).warn("Local E5 unavailable; using lexical search");
        return value -> null;
    }

    @Override public float[] embed(String value) {
        var encoding = tokenizer.encode(value);
        long[] mask = encoding.getAttentionMask();
        try (var ids = OnnxTensor.createTensor(environment, new long[][]{encoding.getIds()});
             var attention = OnnxTensor.createTensor(environment, new long[][]{mask});
             var types = OnnxTensor.createTensor(environment, new long[][]{encoding.getTypeIds()})) {
            var inputs = new HashMap<>(Map.of("input_ids", ids, "attention_mask", attention));
            if (session.getInputNames().contains("token_type_ids")) inputs.put("token_type_ids", types);
            try (var result = session.run(inputs)) {
                var hidden = result.get("last_hidden_state").orElseThrow().getValue();
                return pool(((float[][][]) hidden)[0], mask);
            }
        } catch (OrtException | RuntimeException e) {
            throw new AiFailure("Локальная модель не смогла вычислить индекс");
        }
    }

    static float[] pool(float[][] tokens, long[] mask) {
        // Sum then L2 normalize == attention-masked mean then normalize.
        if (tokens.length != mask.length) throw new IllegalArgumentException("E5 mask size");
        var pooled = new float[SIZE];
        for (int i = 0; i < tokens.length; i++) {
            if (mask[i] == 0) continue;
            if (tokens[i].length != SIZE) throw new IllegalArgumentException("E5 hidden size");
            for (int j = 0; j < SIZE; j++) pooled[j] += tokens[i][j];
        }
        double squared = 0;
        for (float v : pooled) squared += (double) v * v;
        if (!(squared > 0) || !Double.isFinite(squared)) throw new IllegalArgumentException("E5 normalization");
        float length = (float) Math.sqrt(squared);
        for (int j = 0; j < SIZE; j++) pooled[j] /= length;
        return pooled;
    }

    @Override public void close() {
        tokenizer.close();
        try { session.close(); } catch (OrtException ignored) { /* Shutdown. */ }
    }
}
