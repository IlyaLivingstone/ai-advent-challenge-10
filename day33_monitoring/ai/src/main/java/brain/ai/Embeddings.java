package brain.ai;

interface Embeddings extends AutoCloseable {
    /** Returns null when no local model is configured. */
    float[] embed(String value);
    @Override default void close() {}
}
