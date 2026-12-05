package com.ilyalivingstone.aiadvent.day25.testutil;

import com.ilyalivingstone.aiadvent.day25.embed.HashingEmbedder;
import com.ilyalivingstone.aiadvent.day25.index.Analyzers;
import com.ilyalivingstone.aiadvent.day25.index.ChunkJsonlReader;
import com.ilyalivingstone.aiadvent.day25.index.Fields;
import com.ilyalivingstone.aiadvent.day25.index.IndexMeta;
import com.ilyalivingstone.aiadvent.day25.io.Sha256;
import com.ilyalivingstone.aiadvent.day25.model.Chunk;
import org.apache.lucene.document.Document;
import org.apache.lucene.document.Field;
import org.apache.lucene.document.KnnFloatVectorField;
import org.apache.lucene.document.StoredField;
import org.apache.lucene.document.TextField;
import org.apache.lucene.index.IndexWriter;
import org.apache.lucene.index.IndexWriterConfig;
import org.apache.lucene.index.VectorSimilarityFunction;
import org.apache.lucene.store.FSDirectory;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;

/**
 * Строит временный Lucene-индекс из JSONL-фикстуры теми же
 * {@link Fields}/{@link Analyzers}, что и Day 21.
 *
 * <p>Fixture полностью офлайновый: векторы считает {@link HashingEmbedder}
 * ({@code hash-256}), модель и сеть не нужны. Метаданные
 * {@code index-meta.json} пишутся с реальным SHA-256 скопированного
 * {@code chunks.jsonl}, поэтому проверка целостности retrieval проходит так
 * же, как на боевом индексе.</p>
 */
public final class SyntheticIndexFixture {

    public static final Path SOURCE_CHUNKS = Path.of("testdata", "synthetic", "chunks.jsonl");
    public static final Path COMPARISON_CHUNKS =
            Path.of("testdata", "synthetic", "comparison-chunks.jsonl");
    public static final int DIM = 256;
    public static final String EMBEDDER = "hash-256";

    private SyntheticIndexFixture() {
    }

    /** Индекс с 8 чанками и векторами hash-256 (strategy=structured, normalize=l2). */
    public static Fixture create(Path dir) throws IOException, ChunkJsonlReader.ChunkFormatException {
        return build(dir, SOURCE_CHUNKS, true, true, "structured", "l2");
    }

    /** Индекс из контролируемых чанков для raw/restored comparison. */
    public static Fixture createComparison(Path dir)
            throws IOException, ChunkJsonlReader.ChunkFormatException {
        return build(dir, COMPARISON_CHUNKS, true, true, "structured", "l2");
    }

    /** То же, но с заданной strategy/normalize — для проверок S1/S2 и 409. */
    public static Fixture createWithMeta(Path dir, String strategy, String normalize)
            throws IOException, ChunkJsonlReader.ChunkFormatException {
        return build(dir, SOURCE_CHUNKS, true, true, strategy, normalize);
    }

    /** Индекс без векторного поля (метаданные при этом обещают dim=256). */
    public static Fixture createWithoutVectors(Path dir) throws IOException,
            ChunkJsonlReader.ChunkFormatException {
        return build(dir, SOURCE_CHUNKS, false, true, "structured", "l2");
    }

    /** Пустой индекс: 0 документов и 0 строк chunks.jsonl. */
    public static Fixture createEmpty(Path dir)
            throws IOException, ChunkJsonlReader.ChunkFormatException {
        return build(dir, null, false, true, "structured", "l2");
    }

    public static List<Chunk> readSyntheticChunks()
            throws IOException, ChunkJsonlReader.ChunkFormatException {
        return readChunks(SOURCE_CHUNKS);
    }

    public static List<Chunk> readComparisonChunks()
            throws IOException, ChunkJsonlReader.ChunkFormatException {
        return readChunks(COMPARISON_CHUNKS);
    }

    private static List<Chunk> readChunks(Path chunksFile)
            throws IOException, ChunkJsonlReader.ChunkFormatException {
        return ChunkJsonlReader.readAll(chunksFile).stream()
                .map(ChunkJsonlReader.Entry::chunk)
                .toList();
    }

    private static Fixture build(Path dir, Path chunksSource, boolean withVectors, boolean writeMeta,
                                 String strategy, String normalize)
            throws IOException, ChunkJsonlReader.ChunkFormatException {
        List<Chunk> chunks = chunksSource == null ? List.of() : readChunks(chunksSource);
        Files.createDirectories(dir);
        Path chunksCopy = dir.resolve("chunks.jsonl");
        if (chunksSource == null) {
            Files.writeString(chunksCopy, "");
        } else {
            Files.copy(chunksSource, chunksCopy, StandardCopyOption.REPLACE_EXISTING);
        }

        HashingEmbedder embedder = new HashingEmbedder(DIM);
        try (FSDirectory directory = FSDirectory.open(dir);
             IndexWriter writer = new IndexWriter(directory, new IndexWriterConfig(Analyzers.perField()))) {
            for (Chunk chunk : chunks) {
                float[] vector = withVectors ? embedder.embed(chunk.text()) : null;
                writer.addDocument(toDocument(chunk, vector));
            }
            writer.commit();
        }

        if (writeMeta) {
            String sha = Sha256.ofFile(chunksCopy);
            Map<String, Integer> sources = new TreeMap<>();
            for (Chunk chunk : chunks) {
                sources.merge(chunk.source() == null ? "unknown" : chunk.source(), 1, Integer::sum);
            }
            IndexMeta meta = new IndexMeta(
                    IndexMeta.SCHEMA_VERSION,
                    "java:fixture",
                    "2026-12-01T00:00:00Z",
                    "chunks.jsonl",
                    sha,
                    chunks.size(),
                    chunks.size(),
                    withVectors ? chunks.size() : 0,
                    0,
                    DIM,
                    EMBEDDER,
                    "fixture",
                    512,
                    8,
                    "cls",
                    normalize,
                    strategy,
                    Map.copyOf(sources),
                    null,
                    null,
                    "fixture",
                    "chunks.jsonl",
                    "10.1.0",
                    0);
            meta.write(dir);
        }
        return new Fixture(dir, List.copyOf(chunks));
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
        if (vector != null) {
            document.add(new KnnFloatVectorField(Fields.VECTOR, vector, VectorSimilarityFunction.COSINE));
        }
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

    /** Построенный fixture: каталог индекса и исходные чанки. */
    public record Fixture(Path dir, List<Chunk> chunks) {

        public String chunkIdAt(int index) {
            return chunks.get(index).id();
        }

        /** Карта chunk_id → чанк для проверок метаданных. */
        public Map<String, Chunk> byId() {
            Map<String, Chunk> map = new LinkedHashMap<>();
            chunks.forEach(chunk -> map.put(chunk.id(), chunk));
            return Map.copyOf(map);
        }
    }
}
