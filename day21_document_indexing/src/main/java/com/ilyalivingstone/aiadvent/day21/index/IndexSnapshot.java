package com.ilyalivingstone.aiadvent.day21.index;

import com.ilyalivingstone.aiadvent.day21.embed.EmbeddingCacheReader;
import org.apache.lucene.document.Document;
import org.apache.lucene.index.DirectoryReader;
import org.apache.lucene.index.StoredFields;
import org.apache.lucene.store.Directory;
import org.apache.lucene.store.FSDirectory;

import java.io.Closeable;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Снимок каталога индекса для независимых операций (export/verify).
 *
 * <p>Открывает Lucene, {@code index-meta.json}, копию чанков и (если есть)
 * бинарный кэш. Ничего не пересчитывает и не доверяет builder'у: все факты
 * читаются из файлов заново.</p>
 */
public final class IndexSnapshot implements Closeable {

    /** Один Lucene-документ: doc id и все stored-поля. */
    public record StoredDocument(int docId, Document document) {

        public String field(String name) {
            return document.get(name);
        }
    }

    private final Path indexDir;
    private final IndexMeta meta;
    private final Directory directory;
    private final DirectoryReader reader;
    private final List<ChunkJsonlReader.Entry> chunks;
    private final List<StoredDocument> documents;
    private final Map<Integer, float[]> vectors;
    private final int vectorDim;
    private final EmbeddingCacheReader.Report cache;
    private final Path cacheFile;
    private final String cacheError;
    private final List<String> warnings = new ArrayList<>();
    private final List<String> errors = new ArrayList<>();

    private IndexSnapshot(Path indexDir, IndexMeta meta, Directory directory, DirectoryReader reader,
                          List<ChunkJsonlReader.Entry> chunks, List<StoredDocument> documents,
                          Map<Integer, float[]> vectors, int vectorDim,
                          EmbeddingCacheReader.Report cache, Path cacheFile, String cacheError) {
        this.indexDir = indexDir;
        this.meta = meta;
        this.directory = directory;
        this.reader = reader;
        this.chunks = chunks;
        this.documents = documents;
        this.vectors = vectors;
        this.vectorDim = vectorDim;
        this.cache = cache;
        this.cacheFile = cacheFile;
        this.cacheError = cacheError;
    }

    public static IndexSnapshot open(Path indexDir, Path chunksOverride)
            throws IOException, ChunkJsonlReader.ChunkFormatException {
        IndexFiles.requireIndexDir(indexDir);
        IndexMeta meta = IndexMeta.read(indexDir);
        Path chunksFile = chunksOverride;
        if (chunksFile == null) {
            chunksFile = meta.chunksCopy() == null
                    ? IndexFiles.chunksCopy(indexDir)
                    : resolve(indexDir, meta.chunksCopy());
        }
        List<ChunkJsonlReader.Entry> chunks = ChunkJsonlReader.readAll(chunksFile);

        Path cacheFile = meta.cacheFile() == null
                ? IndexFiles.cache(indexDir)
                : resolve(indexDir, meta.cacheFile());
        EmbeddingCacheReader.Report cache = null;
        String cacheError = null;
        Directory directory = FSDirectory.open(indexDir);
        DirectoryReader reader = null;
        try {
            reader = DirectoryReader.open(directory);
            List<StoredDocument> documents = new ArrayList<>(reader.maxDoc());
            StoredFields storedFields = reader.storedFields();
            for (int docId = 0; docId < reader.maxDoc(); docId++) {
                documents.add(new StoredDocument(docId, storedFields.document(docId)));
            }
            Map<Integer, float[]> vectors = LuceneVectors.readAll(reader, Fields.VECTOR);
            int vectorDim = LuceneVectors.dimension(reader, Fields.VECTOR);
            if (Files.isRegularFile(cacheFile)) {
                try {
                    cache = EmbeddingCacheReader.read(cacheFile, meta.dim() > 0 ? meta.dim() : -1);
                } catch (EmbeddingCacheReader.CacheFormatException e) {
                    // Ошибку покажет конкретная проверка; здесь только фиксируем факт.
                    cacheError = e.getMessage();
                    cache = null;
                }
            }
            return new IndexSnapshot(indexDir, meta, directory, reader, chunks, documents,
                    vectors, vectorDim, cache, cacheFile, cacheError);
        } catch (IOException | RuntimeException e) {
            if (reader != null) {
                try {
                    reader.close();
                } catch (IOException ignored) {
                    // исходная ошибка важнее
                }
            }
            try {
                directory.close();
            } catch (IOException ignored) {
                // исходная ошибка важнее
            }
            throw e;
        }
    }

    public Path indexDir() {
        return indexDir;
    }

    public IndexMeta meta() {
        return meta;
    }

    public DirectoryReader reader() {
        return reader;
    }

    public List<ChunkJsonlReader.Entry> chunks() {
        return chunks;
    }

    public List<StoredDocument> documents() {
        return documents;
    }

    public Map<Integer, float[]> luceneVectors() {
        return vectors;
    }

    public int vectorDim() {
        return vectorDim;
    }

    /** Разобранный кэш или {@code null}, если файла нет/он нечитаем. */
    public EmbeddingCacheReader.Report cache() {
        return cache;
    }

    public Path cacheFile() {
        return cacheFile;
    }

    /** Причина, по которой существующий кэш не разобран, или {@code null}. */
    public String cacheError() {
        return cacheError;
    }

    public List<String> warnings() {
        return warnings;
    }

    public List<String> errors() {
        return errors;
    }

    /** Doc id → chunk id (только для документов с полем). */
    public Map<Integer, String> chunkIdsByDoc() {
        Map<Integer, String> result = new LinkedHashMap<>();
        for (StoredDocument document : documents) {
            String id = document.field(Fields.S_CHUNK_ID);
            if (id != null) {
                result.put(document.docId(), id);
            }
        }
        return result;
    }

    private static Path resolve(Path base, String value) {
        Path path = Path.of(value);
        return path.isAbsolute() ? path : base.resolve(path);
    }

    @Override
    public void close() throws IOException {
        IOException failure = null;
        try {
            reader.close();
        } catch (IOException e) {
            failure = e;
        }
        try {
            directory.close();
        } catch (IOException e) {
            if (failure == null) {
                failure = e;
            } else {
                failure.addSuppressed(e);
            }
        }
        if (failure != null) {
            throw failure;
        }
    }
}
