package com.ilyalivingstone.aiadvent.day22.eval;

import com.ilyalivingstone.aiadvent.day22.embed.HashingEmbedder;
import com.ilyalivingstone.aiadvent.day22.index.Analyzers;
import com.ilyalivingstone.aiadvent.day22.index.ChunkJsonlReader;
import com.ilyalivingstone.aiadvent.day22.index.Fields;
import com.ilyalivingstone.aiadvent.day22.index.IndexMeta;
import com.ilyalivingstone.aiadvent.day22.io.Sha256;
import com.ilyalivingstone.aiadvent.day22.model.Chunk;
import org.apache.lucene.document.Document;
import org.apache.lucene.document.Field;
import org.apache.lucene.document.KnnFloatVectorField;
import org.apache.lucene.document.StoredField;
import org.apache.lucene.document.TextField;
import org.apache.lucene.index.IndexWriter;
import org.apache.lucene.index.IndexWriterConfig;
import org.apache.lucene.index.IndexWriterConfig.OpenMode;
import org.apache.lucene.index.VectorSimilarityFunction;
import org.apache.lucene.store.FSDirectory;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;

/**
 * Строит offline fixture-индекс из {@code chunks.jsonl} + {@code index-meta.json}
 * для команды {@code eval --fixture-chunks} и {@code run.sh --offline}.
 *
 * <p>Векторы считает детерминированный {@link HashingEmbedder}; метаданные
 * требуют {@code embedder=hash-<dim>}. Это не семантический индекс и не
 * приёмочный прогон: он нужен только для CI без модели и сети. Для боевого
 * эксперимента готовый Lucene-индекс Day 21 передаётся через
 * {@code --index}/{@code RAG_INDEX_DIR}.</p>
 */
public final class FixtureIndexBuilder {

    /** Построенный fixture: каталог индекса, число чанков и размерность. */
    public record Fixture(Path dir, int chunks, int dim, String embedder) {
    }

    private FixtureIndexBuilder() {
    }

    /**
     * Перестраивает fixture-индекс в {@code outDir}. Lucene-файлы создаются
     * заново ({@code OpenMode.CREATE}), {@code chunks.jsonl} копируется и
     * хэшируется, {@code index-meta.json} перезаписывается детерминированно.
     */
    public static Fixture build(Path sourceChunks, Path outDir)
            throws IOException, ChunkJsonlReader.ChunkFormatException {
        if (sourceChunks == null || !Files.isRegularFile(sourceChunks)) {
            throw new IOException("нет файла chunks.jsonl: " + sourceChunks);
        }
        Path sourceMetaFile = sourceChunks.toAbsolutePath().normalize().getParent()
                .resolve("index-meta.json");
        if (!Files.isRegularFile(sourceMetaFile)) {
            throw new IOException("рядом с " + sourceChunks + " нет index-meta.json");
        }
        IndexMeta sourceMeta = IndexMeta.readFile(sourceMetaFile);
        String embedderName = sourceMeta.embedder() == null ? "" : sourceMeta.embedder();
        if (!embedderName.startsWith("hash-") || sourceMeta.dim() <= 0) {
            throw new IOException("fixture-индекс должен иметь embedder=hash-<dim> и dim>0, а не "
                    + embedderName + " dim=" + sourceMeta.dim());
        }
        List<ChunkJsonlReader.Entry> entries = ChunkJsonlReader.readAll(sourceChunks);
        List<Chunk> chunks = entries.stream().map(ChunkJsonlReader.Entry::chunk).toList();

        Files.createDirectories(outDir);
        Path chunksCopy = outDir.resolve("chunks.jsonl");
        Files.copy(sourceChunks, chunksCopy, StandardCopyOption.REPLACE_EXISTING);

        HashingEmbedder embedder = new HashingEmbedder(sourceMeta.dim());
        IndexWriterConfig writerConfig = new IndexWriterConfig(Analyzers.perField())
                .setOpenMode(OpenMode.CREATE);
        try (FSDirectory directory = FSDirectory.open(outDir);
             IndexWriter writer = new IndexWriter(directory, writerConfig)) {
            for (Chunk chunk : chunks) {
                writer.addDocument(toDocument(chunk, embedder.embed(chunk.text())));
            }
            writer.commit();
        }

        Map<String, Integer> sources = new TreeMap<>();
        for (Chunk chunk : chunks) {
            sources.merge(chunk.source() == null ? "unknown" : chunk.source(), 1, Integer::sum);
        }
        IndexMeta meta = new IndexMeta(
                IndexMeta.SCHEMA_VERSION,
                "java:fixture-eval",
                "2026-12-01T00:00:00Z",
                "chunks.jsonl",
                Sha256.ofFile(chunksCopy),
                chunks.size(),
                chunks.size(),
                chunks.size(),
                0,
                sourceMeta.dim(),
                embedderName,
                sourceMeta.embeddingContext() == null ? "fixture" : sourceMeta.embeddingContext(),
                sourceMeta.maxTokens(),
                sourceMeta.batchSize(),
                sourceMeta.pooling() == null ? IndexMeta.POOLING : sourceMeta.pooling(),
                sourceMeta.normalize() == null ? IndexMeta.NORMALIZE : sourceMeta.normalize(),
                sourceMeta.strategy() == null ? "structured" : sourceMeta.strategy(),
                Map.copyOf(sources),
                null,
                null,
                "fixture",
                "chunks.jsonl",
                "10.1.0",
                0);
        meta.write(outDir);
        return new Fixture(outDir, chunks.size(), sourceMeta.dim(), embedderName);
    }

    private static Document toDocument(Chunk chunk, float[] vector) {
        Document document = new Document();
        addText(document, Fields.TEXT, chunk.text());
        addText(document, Fields.TEXT_RU, chunk.text());
        addText(document, Fields.TITLE, chunk.title());
        addText(document, Fields.SYMBOL, chunk.symbol());
        addText(document, Fields.FQN, chunk.fqn());
        addText(document, Fields.PATH, chunk.path());
        addText(document, Fields.SECTION, chunk.section());

        document.add(new StoredField(Fields.S_CHUNK_ID, chunk.id()));
        document.add(new StoredField(Fields.S_SOURCE, chunk.source()));
        document.add(new StoredField(Fields.S_TITLE, chunk.title()));
        document.add(new StoredField(Fields.S_FILE, chunk.path()));
        document.add(new StoredField(Fields.S_SECTION, chunk.section()));
        document.add(new StoredField(Fields.S_STRATEGY, chunk.strategy()));
        document.add(new StoredField(Fields.S_SYNTHETIC, Boolean.toString(chunk.synthetic())));
        document.add(new StoredField(Fields.S_EXACT_SLICE, Boolean.toString(chunk.exactSlice())));
        if (chunk.startChar() != null) {
            document.add(new StoredField(Fields.S_START_CHAR, chunk.startChar()));
            document.add(new StoredField(Fields.S_END_CHAR, chunk.endChar()));
        }
        if (chunk.syntheticReason() != null) {
            document.add(new StoredField(Fields.S_SYNTHETIC_REASON, chunk.syntheticReason()));
        }
        document.add(new StoredField(Fields.S_START_LINE, chunk.startLine()));
        document.add(new StoredField(Fields.S_END_LINE, chunk.endLine()));
        document.add(new StoredField(Fields.S_TYPE, chunk.type()));
        document.add(new StoredField(Fields.S_SYMBOL_KIND, nullToEmpty(chunk.symbolKind())));
        document.add(new StoredField(Fields.S_SYMBOL, nullToEmpty(chunk.symbol())));
        document.add(new StoredField(Fields.S_FQN, nullToEmpty(chunk.fqn())));
        document.add(new StoredField(Fields.S_NOTE, nullToEmpty(chunk.note())));
        document.add(new StoredField(Fields.S_TEXT, chunk.text()));
        document.add(new StoredField(Fields.S_CHARS, chunk.chars()));
        document.add(new KnnFloatVectorField(Fields.VECTOR, vector, VectorSimilarityFunction.COSINE));
        return document;
    }

    private static void addText(Document document, String field, String value) {
        if (value != null && !value.isEmpty()) {
            document.add(new TextField(field, value, Field.Store.NO));
        }
    }

    private static String nullToEmpty(String value) {
        return value == null ? "" : value;
    }
}
