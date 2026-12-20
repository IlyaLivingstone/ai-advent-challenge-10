package brain.ai;

import ai.djl.huggingface.tokenizers.HuggingFaceTokenizer;
import ai.onnxruntime.OnnxTensor;
import ai.onnxruntime.OrtEnvironment;
import ai.onnxruntime.OrtException;
import ai.onnxruntime.OrtSession;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.HexFormat;
import java.util.Map;
import org.slf4j.LoggerFactory;

/** Local Xenova/bge-m3 dense export. Query and document inputs are both unprefixed. */
final class LocalBge implements AutoCloseable, Embeddings {
    // Pin the pair before invoking native code: old E5 mounts use exactly the same filenames.
    private static final String MODEL_SHA256 = "0826f8c1ab9edf1801db86c61919d4d108e8bfc0b809ec823ad366882ff0b77d";
    private static final String TOKENIZER_SHA256 = "6710678b12670bc442b99edc952c4d996ae309a7020c1fa0096dd245c2faf790";
    private final OrtEnvironment environment;
    private final OrtSession session;
    private final HuggingFaceTokenizer tokenizer;

    private LocalBge(Path directory) throws OrtException, IOException {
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

    static LocalBge open(Path directory) throws IOException, OrtException {
        verify(directory.resolve("tokenizer.json"), TOKENIZER_SHA256);
        verify(directory.resolve("model.onnx"), MODEL_SHA256);
        return new LocalBge(directory);
    }

    private static void verify(Path file, String expected) throws IOException {
        if (!Files.isRegularFile(file)) throw new IOException("Missing BGE-M3 artifact");
        try (var stream = Files.newInputStream(file)) {
            var digest = MessageDigest.getInstance("SHA-256");
            var buffer = new byte[65536];
            for (int n; (n = stream.read(buffer)) != -1;) digest.update(buffer, 0, n);
            if (!HexFormat.of().formatHex(digest.digest()).equals(expected)) {
                throw new IOException("Unexpected BGE-M3 artifact");
            }
        } catch (NoSuchAlgorithmException e) {
            throw new IOException(e);
        }
    }

    static Embeddings load(String directory) {
        if (directory.isBlank()) return value -> null;
        try {
            return open(Path.of(directory));
        } catch (IOException | OrtException | RuntimeException | LinkageError e) {
            // No path or model-provider exceptions in the logs.
        }
        LoggerFactory.getLogger(LocalBge.class).warn("Local BGE-M3 unavailable; using lexical search");
        return value -> null;
    }

    @Override public float[] embed(String value) {
        try {
            return infer(value);
        } catch (OrtException | RuntimeException e) {
            throw new AiFailure("Локальная модель не смогла вычислить индекс");
        }
    }

    private float[] infer(String value) throws OrtException {
        var encoding = tokenizer.encode(value);
        try (var ids = OnnxTensor.createTensor(environment, new long[][]{encoding.getIds()});
             var attention = OnnxTensor.createTensor(environment, new long[][]{encoding.getAttentionMask()});
             var result = session.run(Map.of("input_ids", ids, "attention_mask", attention))) {
            var hidden = result.get("last_hidden_state").orElseThrow().getValue();
            return pool(((float[][][]) hidden)[0]);
        }
    }

    static float[] pool(float[][] tokens) {
        // The unpadded XLM-R sequence starts with CLS; do not average in other tokens.
        if (tokens.length == 0 || tokens[0].length != SIZE) throw new IllegalArgumentException("BGE-M3 hidden size");
        var pooled = tokens[0].clone();
        double squared = 0;
        for (float v : pooled) squared += (double) v * v;
        if (!(squared > 0) || !Double.isFinite(squared)) throw new IllegalArgumentException("BGE-M3 normalization");
        double length = Math.sqrt(squared);
        for (int j = 0; j < SIZE; j++) pooled[j] /= length;
        return pooled;
    }

    @Override public void close() {
        tokenizer.close();
        try { session.close(); } catch (OrtException ignored) { /* Shutdown. */ }
    }
}
