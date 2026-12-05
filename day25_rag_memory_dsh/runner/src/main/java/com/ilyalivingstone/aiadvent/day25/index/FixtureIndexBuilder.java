package com.ilyalivingstone.aiadvent.day25.index;

import com.ilyalivingstone.aiadvent.day25.embed.HashingEmbedder;
import com.ilyalivingstone.aiadvent.day25.io.Sha256;
import com.ilyalivingstone.aiadvent.day25.model.Chunk;
import com.ilyalivingstone.aiadvent.day25.retrieval.RetrievalException;
import org.apache.lucene.document.Document;
import org.apache.lucene.document.Field;
import org.apache.lucene.document.KnnFloatVectorField;
import org.apache.lucene.document.StoredField;
import org.apache.lucene.document.TextField;
import org.apache.lucene.index.DirectoryReader;
import org.apache.lucene.index.IndexWriter;
import org.apache.lucene.index.IndexWriterConfig;
import org.apache.lucene.index.VectorSimilarityFunction;
import org.apache.lucene.store.Directory;
import org.apache.lucene.store.FSDirectory;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.time.Instant;
import java.util.Comparator;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Objects;
import java.util.TreeMap;
import java.util.stream.Stream;

/**
 * Offline fixture: собирает временный Lucene-индекс из каталога с
 * {@code chunks.jsonl} и справочным {@code index-meta.json}.
 *
 * <p>Нужен только для диагностического запуска без bge-m3 и реальных
 * индексов (контракт §10.1: {@code --index testdata/synthetic --embedder
 * hash-256 --allow-fixture-index}). Векторы — детерминированный
 * {@link HashingEmbedder}, поэтому fixture не семантический и не заменяет
 * приёмочный прогон на S1/S2. Каталог собирается в системный temp и
 * переиспользуется по SHA-256 содержимого; репозиторий не пишется.</p>
 */
public final class FixtureIndexBuilder {

    public static final int FIXTURE_DIM = 256;
    public static final String FIXTURE_EMBEDDER = "hash-256";

    private static final String TMP_PREFIX = "day25-fixture-index-";

    private FixtureIndexBuilder() {
    }

    /**
     * @param sourceDir    каталог {@code --index}; реальный Lucene-индекс или fixture-источник
     * @param embedderName имя эмбеддера из CLI/конфига
     * @param allowFixture {@code --allow-fixture-index}
     * @return каталог готового Lucene-индекса (тот же или собранный temp)
     */
    public static Path ensureLuceneIndex(Path sourceDir, String embedderName, boolean allowFixture)
            throws RetrievalException {
        Objects.requireNonNull(sourceDir, "sourceDir");
        Path source = sourceDir.toAbsolutePath().normalize();
        if (!Files.isDirectory(source) || isLuceneIndex(source)) {
            return source;
        }
        if (!allowFixture) {
            return source;
        }
        Path chunksFile = IndexFiles.chunksCopy(source);
        if (!Files.isRegularFile(IndexFiles.meta(source)) || !Files.isRegularFile(chunksFile)) {
            return source;
        }
        String embedder = embedderName == null
                ? ""
                : embedderName.trim().toLowerCase(Locale.ROOT);
        if (!FIXTURE_EMBEDDER.equals(embedder)) {
            throw new RetrievalException(RetrievalException.Kind.CONFIG,
                    "каталог " + source + " — fixture-источник без Lucene-индекса; "
                            + "он собирается только с --embedder " + FIXTURE_EMBEDDER);
        }
        try {
            IndexMeta reference = IndexMeta.read(source);
            if (reference.normalize() != null && !"l2".equalsIgnoreCase(reference.normalize())) {
                throw new RetrievalException(RetrievalException.Kind.CONFIG,
                        "fixture-источник " + source + " требует normalize=l2, а в index-meta "
                                + reference.normalize());
            }
            if (reference.embedder() != null
                    && !reference.embedder().toLowerCase(Locale.ROOT).startsWith("hash-")) {
                throw new RetrievalException(RetrievalException.Kind.CONFIG,
                        "fixture-источник " + source + " собран эмбеддером "
                                + reference.embedder() + ", ожидался hash-*");
            }
            String sha = Sha256.ofFile(chunksFile);
            Path root = Path.of(System.getProperty("java.io.tmpdir"),
                    TMP_PREFIX + sha.substring(0, 12));
            Path target = root.resolve(source.getFileName() == null
                    ? "fixture"
                    : source.getFileName().toString());
            if (!isReusable(target, sha)) {
                build(target, chunksFile, reference);
            }
            return target;
        } catch (IOException e) {
            throw new RetrievalException(RetrievalException.Kind.INDEX,
                    "не удалось собрать offline fixture-индекс из " + source + ": "
                            + e.getMessage(), e);
        } catch (ChunkJsonlReader.ChunkFormatException e) {
            throw new RetrievalException(RetrievalException.Kind.INDEX,
                    "битый chunks.jsonl в fixture-источнике " + source + ": " + e.getMessage(), e);
        }
    }

    private static boolean isLuceneIndex(Path dir) {
        try (Directory directory = FSDirectory.open(dir)) {
            return DirectoryReader.indexExists(directory);
        } catch (IOException | RuntimeException e) {
            return false;
        }
    }

    private static boolean isReusable(Path target, String sourceSha) {
        if (!isLuceneIndex(target) || !Files.isRegularFile(IndexFiles.meta(target))) {
            return false;
        }
        try {
            IndexMeta meta = IndexMeta.read(target);
            return sourceSha.equalsIgnoreCase(meta.chunksSha256())
                    && FIXTURE_EMBEDDER.equals(meta.embedder())
                    && "l2".equalsIgnoreCase(meta.normalize());
        } catch (IOException | RuntimeException e) {
            return false;
        }
    }

    private static void build(Path target, Path chunksFile, IndexMeta reference)
            throws IOException, ChunkJsonlReader.ChunkFormatException {
        List<ChunkJsonlReader.Entry> entries = ChunkJsonlReader.readAll(chunksFile);
        deleteRecursively(target);
        Files.createDirectories(target);
        Path chunksCopy = target.resolve(IndexFiles.CHUNKS_COPY);
        Files.copy(chunksFile, chunksCopy, StandardCopyOption.REPLACE_EXISTING);

        HashingEmbedder embedder = new HashingEmbedder(FIXTURE_DIM);
        try (FSDirectory directory = FSDirectory.open(target);
             IndexWriter writer = new IndexWriter(directory,
                     new IndexWriterConfig(Analyzers.perField()))) {
            for (ChunkJsonlReader.Entry entry : entries) {
                writer.addDocument(toDocument(entry.chunk(), embedder.embed(entry.chunk().text())));
            }
            writer.commit();
        }

        Map<String, Integer> sources = new TreeMap<>();
        for (ChunkJsonlReader.Entry entry : entries) {
            Chunk chunk = entry.chunk();
            sources.merge(chunk.source() == null ? "unknown" : chunk.source(), 1, Integer::sum);
        }
        String strategy = reference.strategy() == null ? "structured" : reference.strategy();
        IndexMeta meta = new IndexMeta(
                IndexMeta.SCHEMA_VERSION,
                "java:fixture",
                Instant.now().toString(),
                IndexFiles.CHUNKS_COPY,
                Sha256.ofFile(chunksCopy),
                entries.size(),
                entries.size(),
                entries.size(),
                0,
                FIXTURE_DIM,
                FIXTURE_EMBEDDER,
                "fixture",
                512,
                8,
                "cls",
                "l2",
                strategy,
                Map.copyOf(sources),
                null,
                null,
                "fixture",
                IndexFiles.CHUNKS_COPY,
                "10.1.0",
                0);
        meta.write(target);
    }

    /** Удаляет только пересобираемый temp-каталог fixture (вне репозитория). */
    private static void deleteRecursively(Path dir) throws IOException {
        if (!Files.exists(dir)) {
            return;
        }
        try (Stream<Path> walk = Files.walk(dir)) {
            walk.sorted(Comparator.reverseOrder()).forEach(path -> {
                try {
                    Files.deleteIfExists(path);
                } catch (IOException e) {
                    throw new java.io.UncheckedIOException(e);
                }
            });
        } catch (java.io.UncheckedIOException e) {
            throw e.getCause();
        }
    }

    private static Document toDocument(Chunk chunk, float[] vector) {
        Document document = new Document();
        document.add(new StoredField(Fields.S_CHUNK_ID, chunk.id()));
        document.add(new StoredField(Fields.S_FILE, chunk.path()));
        if (chunk.section() != null) {
            document.add(new StoredField(Fields.S_SECTION, chunk.section()));
        }
        document.add(new StoredField(Fields.S_TEXT, chunk.text()));
        document.add(new StoredField(Fields.S_START_LINE, chunk.startLine()));
        document.add(new StoredField(Fields.S_END_LINE, chunk.endLine()));
        document.add(new KnnFloatVectorField(Fields.VECTOR, vector,
                VectorSimilarityFunction.COSINE));
        // Индексируемое поле нужно только для совместимости со схемой Day 21.
        document.add(new TextField(Fields.TEXT, chunk.text(), Field.Store.NO));
        return document;
    }
}
