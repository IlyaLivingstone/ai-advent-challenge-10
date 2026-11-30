package com.ilyalivingstone.aiadvent.day21.index;

import com.ilyalivingstone.aiadvent.day21.embed.Embedder;
import com.ilyalivingstone.aiadvent.day21.embed.EmbeddingCache;
import com.ilyalivingstone.aiadvent.day21.io.Sha256;
import com.ilyalivingstone.aiadvent.day21.model.Chunk;
import org.apache.lucene.analysis.Analyzer;
import org.apache.lucene.document.Document;
import org.apache.lucene.document.KnnFloatVectorField;
import org.apache.lucene.document.StoredField;
import org.apache.lucene.document.TextField;
import org.apache.lucene.index.IndexWriter;
import org.apache.lucene.index.IndexWriterConfig;
import org.apache.lucene.index.VectorSimilarityFunction;
import org.apache.lucene.store.Directory;
import org.apache.lucene.store.FSDirectory;
import org.apache.lucene.util.Version;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.time.Instant;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;

/**
 * Сборка Lucene-индекса из JSONL с чанками дня 21.
 *
 * <p>BM25-поля пишутся всегда; векторы bge-m3 — если передан {@link Embedder}.
 * Обязательные метаданные чанка
 * ({@code source/title/file/section/chunk_id/strategy/offsets/synthetic})
 * сохраняются stored-полями, поэтому их можно проверить, открыв Lucene
 * независимо от JSONL. Вектор кэшируется по версионированному ключу
 * {@link EmbeddingContext#cacheKey(String)}: повторная сборка с той же схемой
 * не пересчитывает эмбеддинги.</p>
 *
 * <p>Перенесено из {@code sufler-rc-robot}
 * ({@code ru.a3lab.sufler.search.index.SearchIndexBuilder}) с generic-полями
 * дня 21; убраны repo/commit/unit, duplicate-catalog и оконные чанки.</p>
 */
public final class LuceneIndexBuilder {

    private static final int EMBED_GROUP = 32;
    private static final int CACHE_SAVE_EVERY = 512;

    private LuceneIndexBuilder() {
    }

    /** Прогресс сборки: фаза, сделано, всего. */
    @FunctionalInterface
    public interface Progress {
        void update(String phase, int done, int total);

        static Progress silent() {
            return (phase, done, total) -> {
            };
        }
    }

    /** Результат сборки. */
    public record Result(
            int chunks,
            int indexedDocuments,
            int embedded,
            int fromCache,
            int dim,
            String embedder,
            long durationMs,
            Path indexDir,
            Path cacheFile) {
    }

    public static Result build(Path chunksFile, Path indexDir, Path cacheFile, Embedder embedder, Progress progress)
            throws IOException, ChunkJsonlReader.ChunkFormatException {
        long started = System.currentTimeMillis();
        List<ChunkJsonlReader.Entry> entries = ChunkJsonlReader.readAll(chunksFile);
        if (entries.isEmpty()) {
            throw new IOException("пустой индекс: " + chunksFile);
        }
        String strategy = validate(entries);
        int dim = embedder == null ? 0 : embedder.dim();

        int fromCache = 0;
        int embedded = 0;
        Map<String, String> cacheKeys = new LinkedHashMap<>();
        EmbeddingCache cache = dim > 0 ? EmbeddingCache.load(cacheFile, dim) : null;
        if (cache != null) {
            List<Chunk> missing = new ArrayList<>();
            for (ChunkJsonlReader.Entry entry : entries) {
                Chunk chunk = entry.chunk();
                String key = EmbeddingContext.cacheKey(chunk.id());
                cacheKeys.put(chunk.id(), key);
                if (cache.has(key)) {
                    fromCache++;
                } else {
                    missing.add(chunk);
                }
            }
            progress.update("embed", 0, missing.size());
            int lastSave = 0;
            for (int start = 0; start < missing.size(); start += EMBED_GROUP) {
                int end = Math.min(missing.size(), start + EMBED_GROUP);
                List<Chunk> group = missing.subList(start, end);
                List<String> texts = new ArrayList<>(group.size());
                for (Chunk chunk : group) {
                    texts.add(EmbeddingContext.text(chunk));
                }
                List<float[]> vectors = embedder.embedAll(texts);
                if (vectors.size() != group.size()) {
                    throw new IllegalStateException("эмбеддер вернул " + vectors.size()
                            + " векторов на " + group.size() + " текстов");
                }
                for (int i = 0; i < group.size(); i++) {
                    Chunk chunk = group.get(i);
                    cache.put(EmbeddingContext.cacheKey(chunk.id()), vectors.get(i));
                    embedded++;
                }
                progress.update("embed", end, missing.size());
                if (embedded - lastSave >= CACHE_SAVE_EVERY) {
                    cache.save(cacheFile);
                    lastSave = embedded;
                }
            }
            cache.retainAll(cacheKeys.values());
            cache.save(cacheFile);
        }

        Files.createDirectories(indexDir);
        try (Analyzer analyzer = Analyzers.perField()) {
            IndexWriterConfig config = new IndexWriterConfig(analyzer);
            config.setOpenMode(IndexWriterConfig.OpenMode.CREATE);
            config.setRAMBufferSizeMB(256);
            try (Directory directory = FSDirectory.open(indexDir);
                 IndexWriter writer = new IndexWriter(directory, config)) {
                int done = 0;
                for (ChunkJsonlReader.Entry entry : entries) {
                    Chunk chunk = entry.chunk();
                    float[] vector = cache == null ? null : cache.get(cacheKeys.get(chunk.id()));
                    writer.addDocument(toDocument(chunk, vector));
                    done++;
                    if (done % 500 == 0) {
                        progress.update("index", done, entries.size());
                    }
                }
                progress.update("index", entries.size(), entries.size());
            }
        }

        Path chunksCopy = copyChunks(indexDir, chunksFile);
        Map<String, Integer> sources = new TreeMap<>();
        for (ChunkJsonlReader.Entry entry : entries) {
            sources.merge(entry.chunk().source(), 1, Integer::sum);
        }
        IndexMeta meta = new IndexMeta(
                IndexMeta.SCHEMA_VERSION,
                IndexMeta.TOOL,
                Instant.now().toString(),
                chunksFile.normalize().toString(),
                Sha256.ofFile(chunksFile),
                entries.size(),
                entries.size(),
                embedded,
                fromCache,
                dim,
                embedder == null ? null : embedder.name(),
                embedder == null ? null : EmbeddingContext.VERSION,
                embedder == null ? 0 : embedder.maxTokens(),
                embedder == null ? 0 : embedder.batchSize(),
                embedder == null ? null : IndexMeta.POOLING,
                embedder == null ? null : IndexMeta.NORMALIZE,
                strategy,
                Map.copyOf(sources),
                cache == null ? null : indexRelative(indexDir, cacheFile),
                cache == null ? null : Sha256.ofFile(cacheFile),
                cache == null ? null : EmbeddingContext.CACHE_KEY_PREFIX,
                indexRelative(indexDir, chunksCopy),
                Version.LATEST.toString(),
                System.currentTimeMillis() - started);
        meta.write(indexDir);
        progress.update("meta", 1, 1);
        return new Result(entries.size(), entries.size(), embedded, fromCache, dim,
                embedder == null ? null : embedder.name(),
                System.currentTimeMillis() - started, indexDir, cacheFile);
    }

    /**
     * Проверяет обязательные метаданные и единую стратегию нарезки.
     *
     * @return стратегия индекса ({@code structured} или {@code fixed})
     */
    private static String validate(List<ChunkJsonlReader.Entry> entries) throws ChunkJsonlReader.ChunkFormatException {
        String strategy = null;
        for (ChunkJsonlReader.Entry entry : entries) {
            Chunk chunk = entry.chunk();
            String prefix = "строка " + entry.lineNumber() + " (" + chunk.id() + "): ";
            if (chunk.source() == null) {
                throw new ChunkJsonlReader.ChunkFormatException(prefix + "не задан source");
            }
            if (chunk.title() == null || chunk.title().isBlank()) {
                throw new ChunkJsonlReader.ChunkFormatException(prefix + "не задан title");
            }
            if (chunk.section() == null || chunk.section().isBlank()) {
                throw new ChunkJsonlReader.ChunkFormatException(prefix + "не задан section");
            }
            if (chunk.strategy() == null) {
                throw new ChunkJsonlReader.ChunkFormatException(prefix + "не задан strategy");
            }
            if (chunk.synthetic()) {
                if (chunk.syntheticReason() == null || chunk.syntheticReason().isBlank()) {
                    throw new ChunkJsonlReader.ChunkFormatException(prefix
                            + "synthetic=true требует synthetic_reason");
                }
            } else if (!chunk.exactSlice()) {
                throw new ChunkJsonlReader.ChunkFormatException(prefix
                        + "не-synthetic чанк должен иметь startChar/endChar");
            }
            if (strategy == null) {
                strategy = chunk.strategy();
            } else if (!strategy.equals(chunk.strategy())) {
                throw new ChunkJsonlReader.ChunkFormatException(prefix + "strategy=" + chunk.strategy()
                        + " не совпадает со стратегией индекса " + strategy);
            }
        }
        return strategy;
    }

    /**
     * Путь внутри каталога индекса хранится относительным (портативный
     * {@code index-meta.json}); путь снаружи — абсолютным.
     */
    static String indexRelative(Path indexDir, Path path) {
        Path base = indexDir.toAbsolutePath().normalize();
        Path absolute = path.toAbsolutePath().normalize();
        if (absolute.startsWith(base)) {
            return base.relativize(absolute).toString();
        }
        return absolute.toString();
    }

    private static Path copyChunks(Path indexDir, Path chunksFile) throws IOException {
        Path target = IndexFiles.chunksCopy(indexDir);
        if (Files.exists(target) && Files.isSameFile(target, chunksFile)) {
            return target;
        }
        Files.copy(chunksFile, target, StandardCopyOption.REPLACE_EXISTING);
        return target;
    }

    static Document toDocument(Chunk chunk, float[] vector) {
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
            document.add(new TextField(field, value, org.apache.lucene.document.Field.Store.NO));
        }
    }

    private static String nullToEmpty(String value) {
        return value == null ? "" : value;
    }
}
