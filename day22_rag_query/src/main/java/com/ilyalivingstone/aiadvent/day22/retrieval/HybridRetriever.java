package com.ilyalivingstone.aiadvent.day22.retrieval;

import com.ilyalivingstone.aiadvent.day22.embed.Embedder;
import com.ilyalivingstone.aiadvent.day22.embed.Vectors;
import com.ilyalivingstone.aiadvent.day22.index.Analyzers;
import com.ilyalivingstone.aiadvent.day22.index.ChunkJsonlReader;
import com.ilyalivingstone.aiadvent.day22.index.Fields;
import com.ilyalivingstone.aiadvent.day22.index.IndexFiles;
import com.ilyalivingstone.aiadvent.day22.index.IndexMeta;
import com.ilyalivingstone.aiadvent.day22.io.Sha256;
import com.ilyalivingstone.aiadvent.day22.model.Chunk;
import org.apache.lucene.analysis.Analyzer;
import org.apache.lucene.document.Document;
import org.apache.lucene.index.DirectoryReader;
import org.apache.lucene.index.FloatVectorValues;
import org.apache.lucene.index.LeafReaderContext;
import org.apache.lucene.index.StoredFields;
import org.apache.lucene.search.BooleanClause.Occur;
import org.apache.lucene.search.BooleanQuery;
import org.apache.lucene.search.BoostQuery;
import org.apache.lucene.search.IndexSearcher;
import org.apache.lucene.search.KnnFloatVectorQuery;
import org.apache.lucene.search.Query;
import org.apache.lucene.search.ScoreDoc;
import org.apache.lucene.search.TopDocs;
import org.apache.lucene.store.Directory;
import org.apache.lucene.store.FSDirectory;
import org.apache.lucene.util.QueryBuilder;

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
 * Гибридный retrieval Day 22 над готовым Lucene-индексом Day 21.
 *
 * <p>Схема: BM25 по {@link Fields#QUERY_FIELDS} с весами
 * {@link Fields#QUERY_BOOSTS} + kNN по полю {@link Fields#VECTOR}
 * (query embedding той же моделью, что и при индексации), затем RRF
 * ({@code 1 / (k + rank)}, k=60 по умолчанию). Порядок детерминирован:
 * {@code rrfScore desc}, затем {@code bm25Score desc}, {@code vectorScore desc},
 * затем {@code chunkId asc}.</p>
 *
 * <p>Индекс — runtime-вход: класс не собирает его и не пишет. Метаданные,
 * число документов и SHA-256 {@code chunks.jsonl} сверяются с
 * {@code index-meta.json}, чтобы retrieval не работал по «чужому» каталогу.
 * Текст чанка читается из stored-поля и нужен только prompt'у: в
 * {@link SearchHit#toString()} и CLI-вывод без {@code --show-text} он не
 * попадает.</p>
 */
public final class HybridRetriever implements Retriever {

    private final Path indexDir;
    private final String indexId;
    private final RetrievalConfig config;
    private final Directory directory;
    private final DirectoryReader reader;
    private final IndexSearcher searcher;
    private final IndexMeta meta;
    private final Map<String, Chunk> chunksById;
    private final Analyzer analyzer;
    private final Embedder queryEmbedder;
    private final int vectorDimension;
    private boolean closed;

    /**
     * Открывает индекс и проверяет его целостность.
     *
     * @param indexDir      каталог Lucene-индекса Day 21
     * @param queryEmbedder эмбеддер запроса (может быть {@code null} только при
     *                      {@code config.knn() == false}); retriever становится его
     *                      владельцем и закрывает в {@link #close()}
     * @param config        параметры гибрида
     * @throws RetrievalException нет/битый индекс, нет векторов или модели,
     *                            несовпадение размерности/имени эмбеддера
     */
    public HybridRetriever(Path indexDir, Embedder queryEmbedder, RetrievalConfig config)
            throws RetrievalException {
        Objects.requireNonNull(indexDir, "indexDir");
        this.config = Objects.requireNonNull(config, "config");
        this.indexDir = indexDir.toAbsolutePath().normalize();
        if (!Files.isDirectory(this.indexDir)) {
            throw new RetrievalException(RetrievalException.Kind.INDEX,
                    "нет каталога индекса: " + this.indexDir
                            + " (передайте готовый индекс Day 21 через --index или RAG_INDEX_DIR)");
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
                    "не удалось прочитать " + IndexFiles.META + " в " + this.indexDir + ": " + e.getMessage(), e);
        }
        validateMeta(loadedMeta, this.indexDir);

        Directory openedDirectory = null;
        DirectoryReader openedReader = null;
        try {
            openedDirectory = FSDirectory.open(this.indexDir);
            openedReader = DirectoryReader.open(openedDirectory);
            int maxDoc = openedReader.maxDoc();
            Map<String, Chunk> chunks = readChunks(this.indexDir, loadedMeta, maxDoc);
            if (config.verifyIntegrity() && loadedMeta.chunks() != maxDoc) {
                throw new RetrievalException(RetrievalException.Kind.INTEGRITY,
                        "index-meta.chunks=" + loadedMeta.chunks() + ", а в Lucene " + maxDoc
                                + " документов (" + this.indexDir + ")");
            }
            int dimension = vectorDimension(openedReader);
            Embedder embedder = config.knn()
                    ? validateEmbedder(queryEmbedder, loadedMeta, dimension)
                    : null;

            this.directory = openedDirectory;
            this.reader = openedReader;
            this.searcher = new IndexSearcher(openedReader);
            this.meta = loadedMeta;
            this.chunksById = chunks;
            this.analyzer = Analyzers.perField();
            this.queryEmbedder = embedder;
            this.vectorDimension = dimension;
            this.indexId = indexIdOf(this.indexDir);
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

    private Map<String, Chunk> readChunks(Path indexDir, IndexMeta meta, int maxDoc)
            throws RetrievalException {
        Path chunksFile = IndexFiles.chunksCopy(indexDir);
        boolean present = Files.isRegularFile(chunksFile);
        if (!present) {
            if (config.verifyIntegrity()) {
                throw new RetrievalException(RetrievalException.Kind.INTEGRITY,
                        "нет " + IndexFiles.CHUNKS_COPY + " в " + indexDir
                                + " (нужен для проверки метаданных и целостности)");
            }
            return Map.of();
        }
        List<ChunkJsonlReader.Entry> entries;
        try {
            entries = ChunkJsonlReader.readAll(chunksFile);
        } catch (IOException | ChunkJsonlReader.ChunkFormatException e) {
            throw new RetrievalException(RetrievalException.Kind.INTEGRITY,
                    "битый " + IndexFiles.CHUNKS_COPY + " в " + indexDir + ": " + e.getMessage(), e);
        }
        if (config.verifyIntegrity()) {
            if (meta.chunksSha256() == null || meta.chunksSha256().isBlank()) {
                throw new RetrievalException(RetrievalException.Kind.INTEGRITY,
                        "в " + indexDir + " не указан chunksSha256; целостность данных не проверить");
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
                                + indexDir + "): индекс и чанки разошлись");
            }
            if (entries.size() != meta.chunks()) {
                throw new RetrievalException(RetrievalException.Kind.INTEGRITY,
                        "index-meta.chunks=" + meta.chunks() + ", а в " + IndexFiles.CHUNKS_COPY
                                + " " + entries.size() + " строк (" + indexDir + ")");
            }
            if (entries.size() != maxDoc) {
                throw new RetrievalException(RetrievalException.Kind.INTEGRITY,
                        "в " + IndexFiles.CHUNKS_COPY + " " + entries.size()
                                + " чанков, а в Lucene " + maxDoc + " документов (" + indexDir + ")");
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
        if (embedder == null) {
            throw new RetrievalException(RetrievalException.Kind.CONFIG,
                    "kNN включён, но эмбеддер запроса не задан (нужен bge-m3 через EMBEDDING_MODEL_PATH/--model)");
        }
        if (meta.embedder().startsWith("hash-") && !config.allowFixtureIndex()) {
            throw new RetrievalException(RetrievalException.Kind.CONFIG,
                    "индекс собран фикстурным эмбеддером " + meta.embedder()
                            + "; он разрешён только для offline-тестов (--allow-fixture-index)");
        }
        if (!embedder.name().equals(meta.embedder())) {
            throw new RetrievalException(RetrievalException.Kind.VECTORS,
                    "эмбеддер " + embedder.name() + " не совпадает с embedder индекса "
                            + meta.embedder() + " (" + indexDir + ")");
        }
        if (dimension == 0) {
            throw new RetrievalException(RetrievalException.Kind.VECTORS,
                    "в индексе нет векторов (поле " + Fields.VECTOR + " отсутствует) в " + indexDir
                            + "; пересоберите индекс с эмбеддингами или используйте BM25-only");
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

    @Override
    public List<SearchHit> retrieve(String query, int topK) throws RetrievalException {
        ensureOpen();
        if (query == null || query.isBlank()) {
            throw new RetrievalException(RetrievalException.Kind.QUERY,
                    "пустой запрос: задайте непустой --query (пробелы не считаются запросом)");
        }
        int effectiveTopK = topK > 0 ? topK : config.topK();
        if (effectiveTopK > RetrievalConfig.MAX_TOP_K) {
            throw new RetrievalException(RetrievalException.Kind.CONFIG,
                    "top-k=" + effectiveTopK + " больше допустимого максимума "
                            + RetrievalConfig.MAX_TOP_K);
        }
        if (effectiveTopK < 1) {
            throw new RetrievalException(RetrievalException.Kind.CONFIG,
                    "top-k должен быть >= 1, получено " + effectiveTopK);
        }
        int candidatePool = Math.max(config.candidatePool(), effectiveTopK);
        try {
            List<ScoredDoc> bm25 = config.bm25() ? searchBm25(query, candidatePool) : List.of();
            List<ScoredDoc> vector = config.knn() ? searchKnn(query, candidatePool) : List.of();
            return fuse(bm25, vector, effectiveTopK);
        } catch (IOException e) {
            throw new RetrievalException(RetrievalException.Kind.INTEGRITY,
                    "ошибка чтения Lucene-индекса " + indexDir + ": " + e.getMessage(), e);
        }
    }

    private List<ScoredDoc> searchBm25(String query, int candidatePool) throws RetrievalException {
        BooleanQuery.Builder builder = new BooleanQuery.Builder();
        int clauses = 0;
        for (String field : Fields.QUERY_FIELDS) {
            Query fieldQuery;
            try {
                fieldQuery = new QueryBuilder(analyzer).createBooleanQuery(field, query);
            } catch (RuntimeException e) {
                throw new RetrievalException(RetrievalException.Kind.QUERY,
                        "не удалось разобрать запрос для поля " + field + ": " + e.getMessage(), e);
            }
            if (fieldQuery == null) {
                continue;
            }
            Float boost = Fields.QUERY_BOOSTS.get(field);
            Query boosted = boost != null && boost != 1.0f
                    ? new BoostQuery(fieldQuery, boost)
                    : fieldQuery;
            builder.add(boosted, Occur.SHOULD);
            clauses++;
        }
        if (clauses == 0) {
            throw new RetrievalException(RetrievalException.Kind.QUERY,
                    "запрос не содержит значимых термов после анализа");
        }
        try {
            TopDocs topDocs = searcher.search(builder.build(), candidatePool);
            return toScoredDocs(topDocs);
        } catch (IndexSearcher.TooManyClauses e) {
            throw new RetrievalException(RetrievalException.Kind.QUERY,
                    "слишком длинный запрос: превышен лимит термов Lucene", e);
        } catch (IOException | RuntimeException e) {
            throw new RetrievalException(RetrievalException.Kind.INTEGRITY,
                    "ошибка BM25-поиска по индексу " + indexDir + ": " + e.getMessage(), e);
        }
    }

    private List<ScoredDoc> searchKnn(String query, int candidatePool) throws RetrievalException, IOException {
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
        KnnFloatVectorQuery knnQuery = new KnnFloatVectorQuery(Fields.VECTOR, queryVector, candidatePool);
        TopDocs topDocs = searcher.search(knnQuery, candidatePool);
        return toScoredDocs(topDocs);
    }

    private static List<ScoredDoc> toScoredDocs(TopDocs topDocs) {
        ScoreDoc[] scoreDocs = topDocs.scoreDocs;
        List<ScoredDoc> docs = new ArrayList<>(scoreDocs.length);
        for (int i = 0; i < scoreDocs.length; i++) {
            ScoreDoc scoreDoc = scoreDocs[i];
            docs.add(new ScoredDoc(scoreDoc.doc, i + 1, scoreDoc.score));
        }
        return docs;
    }

    private List<SearchHit> fuse(List<ScoredDoc> bm25, List<ScoredDoc> vector, int topK)
            throws RetrievalException, IOException {
        Map<String, Candidate> candidates = new LinkedHashMap<>();
        StoredFields storedFields = searcher.storedFields();
        for (ScoredDoc doc : bm25) {
            Candidate candidate = candidates.computeIfAbsent(chunkIdOf(storedFields, doc.docId()),
                    id -> new Candidate(id, doc.docId()));
            if (candidate.bm25Rank != null) {
                throw new RetrievalException(RetrievalException.Kind.INTEGRITY,
                        "два Lucene-документа с одним chunk_id=" + candidate.chunkId
                                + " в BM25-выдаче (" + indexDir + ")");
            }
            candidate.bm25Rank = doc.rank();
            candidate.bm25Score = doc.score();
            candidate.rrfScore += 1.0 / (config.rrfK() + doc.rank());
        }
        for (ScoredDoc doc : vector) {
            Candidate candidate = candidates.computeIfAbsent(chunkIdOf(storedFields, doc.docId()),
                    id -> new Candidate(id, doc.docId()));
            if (candidate.vectorRank != null) {
                throw new RetrievalException(RetrievalException.Kind.INTEGRITY,
                        "два Lucene-документа с одним chunk_id=" + candidate.chunkId
                                + " в kNN-выдаче (" + indexDir + ")");
            }
            candidate.vectorRank = doc.rank();
            candidate.vectorScore = doc.score();
            candidate.rrfScore += 1.0 / (config.rrfK() + doc.rank());
        }

        List<Candidate> ordered = new ArrayList<>(candidates.values());
        ordered.sort(Comparator
                .comparingDouble((Candidate candidate) -> candidate.rrfScore).reversed()
                .thenComparing(candidate -> candidate.bm25Score, Comparator.nullsLast(Comparator.reverseOrder()))
                .thenComparing(candidate -> candidate.vectorScore, Comparator.nullsLast(Comparator.reverseOrder()))
                .thenComparing(candidate -> candidate.chunkId));

        List<SearchHit> hits = new ArrayList<>(Math.min(topK, ordered.size()));
        for (int i = 0; i < ordered.size() && i < topK; i++) {
            hits.add(toHit(ordered.get(i), storedFields));
        }
        return List.copyOf(hits);
    }

    private String chunkIdOf(StoredFields storedFields, int docId) throws RetrievalException, IOException {
        Document document = storedFields.document(docId);
        String chunkId = document.get(Fields.S_CHUNK_ID);
        if (chunkId == null || chunkId.isBlank()) {
            throw new RetrievalException(RetrievalException.Kind.INTEGRITY,
                    "у Lucene-документа " + docId + " нет stored-поля " + Fields.S_CHUNK_ID
                            + " (" + indexDir + ")");
        }
        return chunkId;
    }

    private SearchHit toHit(Candidate candidate, StoredFields storedFields)
            throws RetrievalException, IOException {
        Document document = storedFields.document(candidate.docId);
        String chunkId = required(document, Fields.S_CHUNK_ID, candidate.docId);
        String source = document.get(Fields.S_SOURCE);
        String title = document.get(Fields.S_TITLE);
        String file = required(document, Fields.S_FILE, candidate.docId);
        String section = document.get(Fields.S_SECTION);
        int startLine = integer(document, Fields.S_START_LINE, candidate.docId);
        int endLine = integer(document, Fields.S_END_LINE, candidate.docId);
        String text = required(document, Fields.S_TEXT, candidate.docId);
        boolean synthetic = bool(document, Fields.S_SYNTHETIC, candidate.docId);

        if (config.verifyIntegrity()) {
            Chunk chunk = chunksById.get(chunkId);
            if (chunk == null) {
                throw new RetrievalException(RetrievalException.Kind.INTEGRITY,
                        "чанк " + chunkId + " найден в Lucene, но отсутствует в " + IndexFiles.CHUNKS_COPY
                                + " (" + indexDir + ")");
            }
            checkSame("file", file, chunk.path(), chunkId);
            checkSame("source", source, chunk.source(), chunkId);
            checkSame("title", title, chunk.title(), chunkId);
            checkSame("section", section, chunk.section(), chunkId);
            if (startLine != chunk.startLine() || endLine != chunk.endLine()) {
                throw new RetrievalException(RetrievalException.Kind.INTEGRITY,
                        "чанк " + chunkId + ": строки в Lucene " + startLine + "-" + endLine
                                + " не совпадают с chunks.jsonl " + chunk.startLine() + "-" + chunk.endLine());
            }
            if (synthetic != chunk.synthetic()) {
                throw new RetrievalException(RetrievalException.Kind.INTEGRITY,
                        "чанк " + chunkId + ": synthetic в Lucene " + synthetic
                                + " не совпадает с chunks.jsonl " + chunk.synthetic());
            }
            if (!text.equals(chunk.text())) {
                throw new RetrievalException(RetrievalException.Kind.INTEGRITY,
                        "чанк " + chunkId + ": текст в Lucene не совпадает с " + IndexFiles.CHUNKS_COPY);
            }
        }

        return new SearchHit(chunkId, source, title, file, section, startLine, endLine, text, synthetic,
                candidate.bm25Rank, candidate.bm25Score,
                candidate.vectorRank, candidate.vectorScore,
                candidate.rrfScore);
    }

    private void checkSame(String field, String fromIndex, String fromJsonl, String chunkId)
            throws RetrievalException {
        if (!Objects.equals(fromIndex, fromJsonl)) {
            throw new RetrievalException(RetrievalException.Kind.INTEGRITY,
                    "чанк " + chunkId + ": поле " + field + " в Lucene (" + fromIndex
                            + ") не совпадает с chunks.jsonl (" + fromJsonl + ")");
        }
    }

    private static String required(Document document, String field, int docId) throws RetrievalException {
        String value = document.get(field);
        if (value == null) {
            throw new RetrievalException(RetrievalException.Kind.INTEGRITY,
                    "у Lucene-документа " + docId + " нет обязательного stored-поля " + field);
        }
        return value;
    }

    private static int integer(Document document, String field, int docId) throws RetrievalException {
        String value = required(document, field, docId);
        try {
            return Integer.parseInt(value);
        } catch (NumberFormatException e) {
            throw new RetrievalException(RetrievalException.Kind.INTEGRITY,
                    "у Lucene-документа " + docId + " поле " + field + " не целое: " + value, e);
        }
    }

    private static boolean bool(Document document, String field, int docId) throws RetrievalException {
        String value = required(document, field, docId);
        if ("true".equalsIgnoreCase(value)) {
            return true;
        }
        if ("false".equalsIgnoreCase(value)) {
            return false;
        }
        throw new RetrievalException(RetrievalException.Kind.INTEGRITY,
                "у Lucene-документа " + docId + " поле " + field + " не boolean: " + value);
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
    public String indexId() {
        return indexId;
    }

    /** Метаданные открытого индекса (только чтение). */
    public IndexMeta meta() {
        return meta;
    }

    public Path indexDir() {
        return indexDir;
    }

    /** Фактическая размерность векторного поля (0, если векторов нет). */
    public int vectorDimension() {
        return vectorDimension;
    }

    /** Текст чанков не печатается: только id, индекс и число документов. */
    @Override
    public String toString() {
        return "HybridRetriever[indexId=" + indexId
                + ", dir=" + indexDir
                + ", docs=" + reader.maxDoc()
                + ", knn=" + config.knn()
                + ", bm25=" + config.bm25()
                + ']';
    }

    @Override
    public void close() {
        if (closed) {
            return;
        }
        closed = true;
        closeQuietly(reader, directory);
        if (queryEmbedder != null) {
            try {
                queryEmbedder.close();
            } catch (RuntimeException ignored) {
                // закрытие эмбеддера не влияет на уже полученный результат
            }
        }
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

    private record ScoredDoc(int docId, int rank, double score) {
    }

    private static final class Candidate {
        private final String chunkId;
        private final int docId;
        private Integer bm25Rank;
        private Double bm25Score;
        private Integer vectorRank;
        private Double vectorScore;
        private double rrfScore;

        private Candidate(String chunkId, int docId) {
            this.chunkId = chunkId;
            this.docId = docId;
        }
    }
}
