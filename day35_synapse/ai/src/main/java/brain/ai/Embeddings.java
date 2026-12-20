package brain.ai;

interface Embeddings extends AutoCloseable {
    int SIZE = 1024; // Schema contract: brain_chunks, brain_task_search and brain_note_search.
    /** Returns null when no local model is configured. */
    float[] embed(String value);
    @Override default void close() {}
}
