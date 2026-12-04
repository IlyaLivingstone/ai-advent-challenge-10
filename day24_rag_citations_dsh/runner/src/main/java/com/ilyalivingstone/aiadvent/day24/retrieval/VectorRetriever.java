package com.ilyalivingstone.aiadvent.day24.retrieval;

import com.ilyalivingstone.aiadvent.day24.embed.Embedder;
import com.ilyalivingstone.aiadvent.day24.embed.Vectors;
import com.ilyalivingstone.aiadvent.day24.index.ChunkJsonlReader;
import com.ilyalivingstone.aiadvent.day24.index.Fields;
import com.ilyalivingstone.aiadvent.day24.index.IndexFiles;
import com.ilyalivingstone.aiadvent.day24.index.IndexMeta;
import com.ilyalivingstone.aiadvent.day24.io.Sha256;
import com.ilyalivingstone.aiadvent.day24.model.Chunk;
import org.apache.lucene.document.Document;
import org.apache.lucene.index.DirectoryReader;
import org.apache.lucene.index.FloatVectorValues;
import org.apache.lucene.index.LeafReaderContext;
import org.apache.lucene.index.StoredFields;
import org.apache.lucene.search.IndexSearcher;
import org.apache.lucene.search.KnnFloatVectorQuery;
import org.apache.lucene.search.ScoreDoc;
import org.apache.lucene.search.TopDocs;
import org.apache.lucene.store.Directory;
import org.apache.lucene.store.FSDirectory;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;

/**
 * Один открытый Day 21-индекс: vector kNN без реранка, фильтрации и rewrite.
 *
 * <p>Экземпляр создаётся один раз на процесс: Lucene reader, проверка
 * целостности и точные тексты чанков читаются в конструкторе. Эмбеддер
 * запроса общий для всех индексов процесса и <b>не принадлежит</b> этому
 * классу — его закрывает {@link RetrieverFactory.OpenedIndexes}.</p>
 *
 * <p>Порядок выдачи: {@code vector_similarity desc, chunk_id asc}.
 * {@code vector_similarity = 2 * luceneScore - 1} (6 знаков), см. контракт
 * §4.3. Никаких gold/trap-полей retrieval не читает.</p>
 */
public final class VectorRetriever implements AutoCloseable {

    /** Размер выдачи контекста Day 24 (контракт §3.2). */
    public static final int MIN_TOP_K = 1;
    public static final int MAX_TOP_K = 10;
    public static final int DEFAULT_TOP_K = 5;

    private static final int MAX_QUERY_LENGTH = 4000;

    private final Path indexDir;
    private final String indexId;
    private final Directory directory;
    private final DirectoryReader reader;
    private final IndexSearcher searcher;
    private final IndexMeta meta;
    private final Map<String, ChunkView> chunksById;
    private final Embedder queryEmbedder;
    private final int vectorDimension;
    private final boolean verifyIntegrity;
    private final boolean allowFixtureIndex;
    private boolean closed;

    public VectorRetriever(Path indexDir, String indexId, Embedder queryEmbedder,
                           boolean verifyIntegrity, boolean allowFixtureIndex)
            throws RetrievalException {
        Objects.requireNonNull(indexDir, "indexDir");
        this.indexDir = indexDir.toAbsolutePath().normalize();
        this.indexId = indexId;
        this.verifyIntegrity = verifyIntegrity;
        this.allowFixtureIndex = allowFixtureIndex;
        if (!Files.isDirectory(this.indexDir)) {
            throw new RetrievalException(RetrievalException.Kind.INDEX,
                    "нет каталога индекса: " + this.indexDir
                            + " (передайте готовый индекс через --index или CITATION_INDEX_DIR_S1/_S2)");
        }
        if (!Files.isRegularFile(IndexFiles.meta(this.indexDir))) {
            throw new RetrievalException(RetrievalException.Kind.INDEX,
                    "нет " + IndexFiles.META + " в " + this.indexDir);
        }

        IndexMeta loadedMeta;
        try {
            loadedMeta = IndexMeta.read(this.indexDir);
        } catch (IOException e) {
            throw new RetrievalException(RetrievalException.Kind.INDEX,
                    "не удалось прочитать " + IndexFiles.META + " в " + this.indexDir + ": "
                            + e.getMessage(), e);
        }
        validateMeta(loadedMeta, this.indexDir);

        Directory openedDirectory = null;
        DirectoryReader openedReader = null;
        try {
            openedDirectory = FSDirectory.open(this.indexDir);
            openedReader = DirectoryReader.open(openedDirectory);
            int maxDoc = openedReader.maxDoc();
            Map<String, Chunk> jsonlChunks = readChunksCopy(this.indexDir, loadedMeta, maxDoc);
            if (verifyIntegrity && loadedMeta.chunks() != maxDoc) {
                throw new RetrievalException(RetrievalException.Kind.INTEGRITY,
                        "index-meta.chunks=" + loadedMeta.chunks() + ", а в Lucene " + maxDoc
                                + " документов (" + this.indexDir + ")");
            }
            int dimension = vectorDimension(openedReader);
            Embedder embedder = validateEmbedder(queryEmbedder, loadedMeta, dimension);

            this.directory = openedDirectory;
            this.reader = openedReader;
            this.searcher = new IndexSearcher(openedReader);
            this.meta = loadedMeta;
            this.vectorDimension = dimension;
            this.queryEmbedder = embedder;
            this.chunksById = readChunkViews(maxDoc, jsonlChunks);
        } catch (RetrievalException e) {
            closeQuietly(openedReader, openedDirectory);
            throw e;
        } catch (IOException e) {
            closeQuietly(openedReader, openedDirectory);
            throw new RetrievalException(RetrievalException.Kind.INTEGRITY,
                    "не удалось открыть Lucene-индекс " + this.indexDir + ": " + e.getMessage(), e);
        }
    }

    private static void validateMeta(IndexMeta meta, Path indexDir) throws RetrievalException {
        if (meta.schemaVersion() != IndexMeta.SCHEMA_VERSION) {
            throw new RetrievalException(RetrievalException.Kind.INTEGRITY,
                    "неподдерживаемая schemaVersion=" + meta.schemaVersion() + " в " + indexDir
                            + " (ожидалась " + IndexMeta.SCHEMA_VERSION + ")");
        }
        if (meta.dim() <= 0) {
            throw new RetrievalException(RetrievalException.Kind.INTEGRITY,
                    "index-meta.dim=" + meta.dim() + " в " + indexDir + " (ожидалось > 0)");
        }
        if (meta.embedder() == null || meta.embedder().isBlank()) {
            throw new RetrievalException(RetrievalException.Kind.INTEGRITY,
                    "в " + indexDir + " не указан embedder в " + IndexFiles.META);
        }
        if (meta.chunks() < 0) {
            throw new RetrievalException(RetrievalException.Kind.INTEGRITY,
                    "index-meta.chunks=" + meta.chunks() + " в " + indexDir);
        }
    }

    /**
     * Копия chunks.jsonl из каталога индекса — только для проверки
     * целостности Lucene. Gold и trap-поля сюда не входят.
     */
    private Map<String, Chunk> readChunksCopy(Path dir, IndexMeta meta, int maxDoc)
            throws RetrievalException {
        Path chunksFile = IndexFiles.chunksCopy(dir);
        boolean present = Files.isRegularFile(chunksFile);
        if (!present) {
            if (verifyIntegrity) {
                throw new RetrievalException(RetrievalException.Kind.INTEGRITY,
                        "нет " + IndexFiles.CHUNKS_COPY + " в " + dir
                                + " (нужен для проверки метаданных и целостности)");
            }
            return Map.of();
        }
        List<ChunkJsonlReader.Entry> entries;
        try {
            entries = ChunkJsonlReader.readAll(chunksFile);
        } catch (IOException | ChunkJsonlReader.ChunkFormatException e) {
            throw new RetrievalException(RetrievalException.Kind.INTEGRITY,
                    "битый " + IndexFiles.CHUNKS_COPY + " в " + dir + ": " + e.getMessage(), e);
        }
        if (verifyIntegrity) {
            if (meta.chunksSha256() == null || meta.chunksSha256().isBlank()) {
                throw new RetrievalException(RetrievalException.Kind.INTEGRITY,
                        "в " + dir + " не указан chunksSha256; целостность данных не проверить");
            }
            String actual;
            try {
                actual = Sha256.ofFile(chunksFile);
            } catch (IOException e) {
                throw new RetrievalException(RetrievalException.Kind.INTEGRITY,
                        "не удалось посчитать SHA-256 " + chunksFile + ": " + e.getMessage(), e);
            }
            if (!actual.equalsIgnoreCase(meta.chunksSha256())) {
                throw new RetrievalException(RetrievalException.Kind.INTEGRITY,
                        "SHA-256 " + IndexFiles.CHUNKS_COPY + " не совпадает с index-meta ("
                                + dir + "): индекс и чанки разошлись");
            }
            if (entries.size() != meta.chunks()) {
                throw new RetrievalException(RetrievalException.Kind.INTEGRITY,
                        "index-meta.chunks=" + meta.chunks() + ", а в " + IndexFiles.CHUNKS_COPY
                                + " " + entries.size() + " строк (" + dir + ")");
            }
            if (entries.size() != maxDoc) {
                throw new RetrievalException(RetrievalException.Kind.INTEGRITY,
                        "в " + IndexFiles.CHUNKS_COPY + " " + entries.size()
                                + " чанков, а в Lucene " + maxDoc + " документов (" + dir + ")");
            }
        }
        Map<String, Chunk> byId = new LinkedHashMap<>(Math.max(16, entries.size() * 2));
        for (ChunkJsonlReader.Entry entry : entries) {
            Chunk chunk = entry.chunk();
            Chunk previous = byId.putIfAbsent(chunk.id(), chunk);
            if (previous != null) {
                throw new RetrievalException(RetrievalException.Kind.INTEGRITY,
                        "дубликат chunk_id=" + chunk.id() + " в " + chunksFile
                                + " (строки " + entry.lineNumber() + ")");
            }
        }
        return Map.copyOf(byId);
    }

    /**
     * Читает точные тексты и метаданные всех чанков из stored-полей Lucene.
     * Это единственный источник для {@code /context}; Host-side verification
     * получает эти тексты только через {@code /context}.
     */
    private Map<String, ChunkView> readChunkViews(int maxDoc, Map<String, Chunk> jsonlChunks)
            throws RetrievalException {
        Map<String, ChunkView> views = new LinkedHashMap<>(Math.max(16, maxDoc * 2));
        try {
            StoredFields storedFields = searcher.storedFields();
            for (int docId = 0; docId < maxDoc; docId++) {
                Document document = storedFields.document(docId);
                String chunkId = required(document, Fields.S_CHUNK_ID, docId);
                String file = required(document, Fields.S_FILE, docId);
                String section = document.get(Fields.S_SECTION);
                String text = required(document, Fields.S_TEXT, docId);
                int startLine = integer(document, Fields.S_START_LINE, docId);
                int endLine = integer(document, Fields.S_END_LINE, docId);
                ChunkView view = new ChunkView(chunkId, file, section, text, startLine, endLine);
                ChunkView previous = views.putIfAbsent(chunkId, view);
                if (previous != null) {
                    throw new RetrievalException(RetrievalException.Kind.INTEGRITY,
                            "два Lucene-документа с одним chunk_id=" + chunkId
                                    + " (" + indexDir + ")");
                }
                if (verifyIntegrity && !jsonlChunks.isEmpty()) {
                    verifyAgainstChunksCopy(view, jsonlChunks.get(chunkId));
                }
            }
        } catch (IOException e) {
            throw new RetrievalException(RetrievalException.Kind.INTEGRITY,
                    "ошибка чтения stored-полей Lucene " + indexDir + ": " + e.getMessage(), e);
        }
        return Map.copyOf(views);
    }

    private void verifyAgainstChunksCopy(ChunkView view, Chunk chunk) throws RetrievalException {
        if (chunk == null) {
            throw new RetrievalException(RetrievalException.Kind.INTEGRITY,
                    "чанк " + view.chunkId() + " найден в Lucene, но отсутствует в "
                            + IndexFiles.CHUNKS_COPY + " (" + indexDir + ")");
        }
        if (!Objects.equals(view.file(), chunk.path())) {
            throw new RetrievalException(RetrievalException.Kind.INTEGRITY,
                    "чанк " + view.chunkId() + ": file в Lucene (" + view.file()
                            + ") не совпадает с chunks.jsonl (" + chunk.path() + ")");
        }
        if (!Objects.equals(view.section(), chunk.section())) {
            throw new RetrievalException(RetrievalException.Kind.INTEGRITY,
                    "чанк " + view.chunkId() + ": section в Lucene (" + view.section()
                            + ") не совпадает с chunks.jsonl (" + chunk.section() + ")");
        }
        if (!view.text().equals(chunk.text())) {
            throw new RetrievalException(RetrievalException.Kind.INTEGRITY,
                    "чанк " + view.chunkId() + ": текст в Lucene не совпадает с "
                            + IndexFiles.CHUNKS_COPY);
        }
        if (view.startLine() != chunk.startLine() || view.endLine() != chunk.endLine()) {
            throw new RetrievalException(RetrievalException.Kind.INTEGRITY,
                    "чанк " + view.chunkId() + ": строки в Lucene " + view.lines()
                            + " не совпадают с chunks.jsonl " + chunk.lines());
        }
    }

    private static int vectorDimension(DirectoryReader reader) throws IOException {
        for (LeafReaderContext context : reader.leaves()) {
            FloatVectorValues values = context.reader().getFloatVectorValues(Fields.VECTOR);
            if (values != null) {
                return values.dimension();
            }
        }
        return 0;
    }

    private Embedder validateEmbedder(Embedder embedder, IndexMeta meta, int dimension)
            throws RetrievalException {
        if (meta.embedder().startsWith("hash-") && !allowFixtureIndex) {
            throw new RetrievalException(RetrievalException.Kind.CONFIG,
                    "индекс собран фикстурным эмбеддером " + meta.embedder()
                            + "; он разрешён только для offline-тестов (--allow-fixture-index)");
        }
        if (embedder == null) {
            throw new RetrievalException(RetrievalException.Kind.CONFIG,
                    "kNN включён, но эмбеддер запроса не задан "
                            + "(нужен bge-m3 через EMBEDDING_MODEL_PATH/--embedding-model)");
        }
        if (!embedder.name().equals(meta.embedder())) {
            throw new RetrievalException(RetrievalException.Kind.VECTORS,
                    "эмбеддер " + embedder.name() + " не совпадает с embedder индекса "
                            + meta.embedder() + " (" + indexDir + ")");
        }
        if (dimension == 0) {
            throw new RetrievalException(RetrievalException.Kind.VECTORS,
                    "в индексе нет векторов (поле " + Fields.VECTOR + " отсутствует) в " + indexDir);
        }
        if (dimension != meta.dim()) {
            throw new RetrievalException(RetrievalException.Kind.VECTORS,
                    "размерность векторов в индексе " + dimension + " не совпадает с index-meta.dim="
                            + meta.dim() + " (" + indexDir + ")");
        }
        if (embedder.dim() != meta.dim()) {
            throw new RetrievalException(RetrievalException.Kind.VECTORS,
                    "размерность эмбеддера " + embedder.dim() + " не совпадает с dim индекса "
                            + meta.dim() + " (" + indexDir + ")");
        }
        return embedder;
    }

    /**
     * Проверяет, что similarity-семантика индекса — COSINE+l2. Иначе
     * {@code vector_similarity = 2*score-1} и abstainThreshold публиковать нельзя.
     */
    public void requireCosineSemantics() throws RetrievalException {
        if (!"l2".equalsIgnoreCase(meta.normalize())) {
            throw new RetrievalException(RetrievalException.Kind.SIMILARITY,
                    "index-meta.normalize=" + meta.normalize() + " в " + indexDir
                            + "; similarity/abstainThreshold требуют normalize=l2");
        }
    }

    /**
     * kNN-контекст Day 24: ровно {@code topK} ближайших чанков в порядке
     * {@code vector_similarity desc, chunk_id asc}. Без threshold-фильтра,
     * без реранка и без знаний о gold/trap.
     */
    public List<RetrievalHit> knn(String query, int topK) throws RetrievalException {
        ensureOpen();
        if (query == null || query.isBlank()) {
            throw new RetrievalException(RetrievalException.Kind.QUERY,
                    "пустой запрос: нужен непустой query (пробелы не считаются запросом)");
        }
        if (query.length() > MAX_QUERY_LENGTH) {
            throw new RetrievalException(RetrievalException.Kind.QUERY,
                    "query длиннее " + MAX_QUERY_LENGTH + " символов");
        }
        if (topK < MIN_TOP_K || topK > MAX_TOP_K) {
            throw new RetrievalException(RetrievalException.Kind.CONFIG,
                    "top_k должен быть в диапазоне " + MIN_TOP_K + ".." + MAX_TOP_K
                            + ", получено " + topK);
        }
        try {
            float[] queryVector;
            try {
                queryVector = queryEmbedder.embed(query);
            } catch (RuntimeException e) {
                throw new RetrievalException(RetrievalException.Kind.MODEL,
                        "не удалось посчитать embedding запроса моделью " + queryEmbedder.name()
                                + ": " + e.getMessage(), e);
            }
            if (queryVector == null || queryVector.length != meta.dim()) {
                throw new RetrievalException(RetrievalException.Kind.VECTORS,
                        "эмбеддер вернул вектор размерности "
                                + (queryVector == null ? "null" : queryVector.length)
                                + ", ожидалась " + meta.dim());
            }
            if (!Vectors.finite(queryVector) || Vectors.norm(queryVector) == 0.0) {
                throw new RetrievalException(RetrievalException.Kind.QUERY,
                        "эмбеддинг запроса пустой или содержит нечисловые компоненты");
            }
            KnnFloatVectorQuery knnQuery = new KnnFloatVectorQuery(Fields.VECTOR, queryVector, topK);
            TopDocs topDocs = searcher.search(knnQuery, topK);
            List<RetrievalHit> hits = new ArrayList<>(topDocs.scoreDocs.length);
            StoredFields storedFields = searcher.storedFields();
            for (ScoreDoc scoreDoc : topDocs.scoreDocs) {
                Document document = storedFields.document(scoreDoc.doc);
                String chunkId = required(document, Fields.S_CHUNK_ID, scoreDoc.doc);
                ChunkView view = chunksById.get(chunkId);
                if (view == null) {
                    throw new RetrievalException(RetrievalException.Kind.INTEGRITY,
                            "чанк " + chunkId + " из kNN отсутствует в stored-полях индекса "
                                    + indexDir);
                }
                double score = scoreDoc.score;
                hits.add(new RetrievalHit(view.chunkId(), view.file(), view.section(), view.text(),
                        view.startLine(), view.endLine(),
                        Scores.round6(score), Scores.similarityFromLuceneScore(score)));
            }
            hits.sort(Comparator
                    .comparingDouble(RetrievalHit::vectorSimilarity).reversed()
                    .thenComparing(RetrievalHit::chunkId));
            return List.copyOf(hits);
        } catch (IOException e) {
            throw new RetrievalException(RetrievalException.Kind.INTEGRITY,
                    "ошибка kNN-поиска по индексу " + indexDir + ": " + e.getMessage(), e);
        }
    }

    public IndexInfo info() {
        return new IndexInfo(indexId, meta.strategy(), meta.chunks(), meta.embedder(),
                meta.dim(), meta.normalize());
    }

    public String indexId() {
        return indexId;
    }

    public IndexMeta meta() {
        return meta;
    }

    public Path indexDir() {
        return indexDir;
    }

    public int vectorDimension() {
        return vectorDimension;
    }

    public int maxDoc() {
        return reader.maxDoc();
    }

    public int chunkCount() {
        return chunksById.size();
    }

    private static String required(Document document, String field, int docId)
            throws RetrievalException {
        String value = document.get(field);
        if (value == null || value.isBlank()) {
            throw new RetrievalException(RetrievalException.Kind.INTEGRITY,
                    "у Lucene-документа " + docId + " нет обязательного stored-поля " + field);
        }
        return value;
    }

    private static int integer(Document document, String field, int docId)
            throws RetrievalException {
        String value = required(document, field, docId);
        try {
            return Integer.parseInt(value);
        } catch (NumberFormatException e) {
            throw new RetrievalException(RetrievalException.Kind.INTEGRITY,
                    "у Lucene-документа " + docId + " поле " + field + " не целое: " + value, e);
        }
    }

    private void ensureOpen() throws RetrievalException {
        if (closed) {
            throw new RetrievalException(RetrievalException.Kind.CONFIG, "retriever уже закрыт");
        }
    }

    /** Идентификатор индекса по каталогу: {@code s1}/{@code s2} или basename. */
    public static String indexIdOf(Path indexDir) {
        Path name = indexDir.toAbsolutePath().normalize().getFileName();
        String base = name == null ? "index" : name.toString();
        if ("index-s1".equals(base)) {
            return "s1";
        }
        if ("index-s2".equals(base)) {
            return "s2";
        }
        return base;
    }

    @Override
    public String toString() {
        return "VectorRetriever[indexId=" + indexId
                + ", dir=" + indexDir
                + ", docs=" + reader.maxDoc()
                + ", embedder=" + meta.embedder()
                + ", normalize=" + meta.normalize()
                + ']';
    }

    @Override
    public void close() {
        if (closed) {
            return;
        }
        closed = true;
        closeQuietly(reader, directory);
    }

    private static void closeQuietly(DirectoryReader reader, Directory directory) {
        if (reader != null) {
            try {
                reader.close();
            } catch (IOException ignored) {
                // закрытие не влияет на результат
            }
        }
        if (directory != null) {
            try {
                directory.close();
            } catch (IOException ignored) {
                // закрытие не влияет на результат
            }
        }
    }
}
