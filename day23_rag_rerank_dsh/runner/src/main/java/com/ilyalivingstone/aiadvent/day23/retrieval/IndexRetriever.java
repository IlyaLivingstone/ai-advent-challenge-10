package com.ilyalivingstone.aiadvent.day23.retrieval;

import com.ilyalivingstone.aiadvent.day23.embed.Embedder;
import com.ilyalivingstone.aiadvent.day23.embed.Vectors;
import com.ilyalivingstone.aiadvent.day23.index.Analyzers;
import com.ilyalivingstone.aiadvent.day23.index.ChunkJsonlReader;
import com.ilyalivingstone.aiadvent.day23.index.Fields;
import com.ilyalivingstone.aiadvent.day23.index.IndexFiles;
import com.ilyalivingstone.aiadvent.day23.index.IndexMeta;
import com.ilyalivingstone.aiadvent.day23.io.Sha256;
import com.ilyalivingstone.aiadvent.day23.model.Chunk;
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
 * Один открытый индекс Day 21 и оба первых этапа retrieval Day 23.
 *
 * <p>Экземпляр создаётся один раз на процесс: Lucene reader и проверка
 * целостности выполняются в конструкторе. Эмбеддер запроса общий для всех
 * индексов процесса и <b>не принадлежит</b> этому классу — его закрывает
 * владелец {@link OpenedIndexes}.</p>
 *
 * <p>Методы возвращают кандидатов в детерминированном порядке:
 * kNN — {@code vectorScore desc, chunkId asc}; BM25 — {@code bm25Score desc,
 * chunkId asc}; hybrid — {@code rrfScore desc, bm25Score desc,
 * vectorScore desc, chunkId asc}.</p>
 */
public final class IndexRetriever implements AutoCloseable {

    private final Path indexDir;
    private final String indexId;
    private final Directory directory;
    private final DirectoryReader reader;
    private final IndexSearcher searcher;
    private final IndexMeta meta;
    private final Map<String, Chunk> chunksById;
    private final Analyzer analyzer;
    private final Analyzer codeAnalyzer;
    private final Embedder queryEmbedder;
    private final int vectorDimension;
    private final boolean verifyIntegrity;
    private final boolean allowFixtureIndex;
    private boolean closed;

    public IndexRetriever(Path indexDir, String indexId, Embedder queryEmbedder, int rrfK,
                          boolean verifyIntegrity, boolean allowFixtureIndex)
            throws RetrievalException {
        Objects.requireNonNull(indexDir, "indexDir");
        if (rrfK != RetrievalParams.RRF_K) {
            throw new RetrievalException(RetrievalException.Kind.CONFIG,
                    "rrfK зафиксирован контрактом: " + RetrievalParams.RRF_K);
        }
        this.indexDir = indexDir.toAbsolutePath().normalize();
        this.indexId = indexId;
        this.verifyIntegrity = verifyIntegrity;
        this.allowFixtureIndex = allowFixtureIndex;
        if (!Files.isDirectory(this.indexDir)) {
            throw new RetrievalException(RetrievalException.Kind.INDEX,
                    "нет каталога индекса: " + this.indexDir
                            + " (передайте готовый индекс Day 21 через --index или RERANK_INDEX_DIR_S1/_S2)");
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
            Map<String, Chunk> chunks = readChunks(this.indexDir, loadedMeta, maxDoc);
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
            this.chunksById = chunks;
            this.analyzer = Analyzers.perField();
            this.codeAnalyzer = Analyzers.code();
            this.queryEmbedder = embedder;
            this.vectorDimension = dimension;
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
            if (verifyIntegrity) {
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
        if (verifyIntegrity) {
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
     * {@code vector_similarity = 2*score-1} и threshold публиковать нельзя.
     */
    public void requireCosineSemantics() throws RetrievalException {
        if (!"l2".equalsIgnoreCase(meta.normalize())) {
            throw new RetrievalException(RetrievalException.Kind.SIMILARITY,
                    "index-meta.normalize=" + meta.normalize() + " в " + indexDir
                            + "; threshold/vector_similarity требуют normalize=l2");
        }
    }

    /** kNN-кандидаты в порядке {@code vectorScore desc, chunkId asc}. */
    public List<Candidate> knnCandidates(String query, int depth) throws RetrievalException {
        ensureOpen();
        if (query == null || query.isBlank()) {
            throw new RetrievalException(RetrievalException.Kind.QUERY,
                    "пустой запрос: нужен непустой query (пробелы не считаются запросом)");
        }
        if (depth < 1) {
            throw new RetrievalException(RetrievalException.Kind.CONFIG,
                    "глубина kNN должна быть >= 1, получено " + depth);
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
            KnnFloatVectorQuery knnQuery = new KnnFloatVectorQuery(Fields.VECTOR, queryVector, depth);
            TopDocs topDocs = searcher.search(knnQuery, depth);
            List<Candidate> candidates = toCandidates(topDocs, true);
            candidates.sort(Comparator
                    .comparingDouble((Candidate candidate) -> candidate.vectorScore()).reversed()
                    .thenComparing(Candidate::chunkId));
            assignRanks(candidates, true);
            return List.copyOf(candidates);
        } catch (IOException e) {
            throw new RetrievalException(RetrievalException.Kind.INTEGRITY,
                    "ошибка kNN-поиска по индексу " + indexDir + ": " + e.getMessage(), e);
        }
    }

    /** BM25-кандидаты в порядке {@code bm25Score desc, chunkId asc}. */
    public List<Candidate> bm25Candidates(String query, int depth) throws RetrievalException {
        ensureOpen();
        if (query == null || query.isBlank()) {
            throw new RetrievalException(RetrievalException.Kind.QUERY,
                    "пустой запрос: нужен непустой query (пробелы не считаются запросом)");
        }
        if (depth < 1) {
            throw new RetrievalException(RetrievalException.Kind.CONFIG,
                    "глубина BM25 должна быть >= 1, получено " + depth);
        }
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
            TopDocs topDocs = searcher.search(builder.build(), depth);
            List<Candidate> candidates = toCandidates(topDocs, false);
            candidates.sort(Comparator
                    .comparingDouble((Candidate candidate) -> candidate.bm25Score()).reversed()
                    .thenComparing(Candidate::chunkId));
            assignRanks(candidates, false);
            return List.copyOf(candidates);
        } catch (IndexSearcher.TooManyClauses e) {
            throw new RetrievalException(RetrievalException.Kind.QUERY,
                    "слишком длинный запрос: превышен лимит термов Lucene", e);
        } catch (IOException | RuntimeException e) {
            throw new RetrievalException(RetrievalException.Kind.INTEGRITY,
                    "ошибка BM25-поиска по индексу " + indexDir + ": " + e.getMessage(), e);
        }
    }

    /**
     * Hybrid: BM25 + kNN, RRF {@code 1/(60+rank)}, затем детерминированная
     * сортировка контракта. Возвращает не больше {@code depth} кандидатов.
     */
    public List<Candidate> hybridCandidates(String query, int depth) throws RetrievalException {
        List<Candidate> bm25 = bm25Candidates(query, depth);
        List<Candidate> vector = knnCandidates(query, depth);

        Map<String, Candidate> candidates = new LinkedHashMap<>();
        for (Candidate doc : bm25) {
            Candidate candidate = candidates.computeIfAbsent(doc.chunkId(),
                    id -> new Candidate(id, doc.docId()));
            candidate.bm25Rank(doc.bm25Rank());
            candidate.bm25Score(doc.bm25Score());
            candidate.addRrf(1.0 / (RetrievalParams.RRF_K + doc.bm25Rank()));
        }
        for (Candidate doc : vector) {
            Candidate candidate = candidates.computeIfAbsent(doc.chunkId(),
                    id -> new Candidate(id, doc.docId()));
            candidate.vectorRank(doc.vectorRank());
            candidate.vectorScore(doc.vectorScore());
            candidate.addRrf(1.0 / (RetrievalParams.RRF_K + doc.vectorRank()));
        }

        List<Candidate> ordered = new ArrayList<>(candidates.values());
        ordered.sort(Comparator
                .comparingDouble(Candidate::rrfScore).reversed()
                .thenComparing((Candidate candidate) -> candidate.bm25Score(),
                        Candidate::compareDescNullsLast)
                .thenComparing((Candidate candidate) -> candidate.vectorScore(),
                        Candidate::compareDescNullsLast)
                .thenComparing(Candidate::chunkId));
        if (ordered.size() > depth) {
            ordered = new ArrayList<>(ordered.subList(0, depth));
        }
        return List.copyOf(ordered);
    }

    /**
     * Дополняет кандидата метаданными чанка и превращает в hit. Текст
     * читается из stored-поля для rerank, проверок и ручного /context.
     */
    public RetrievalHit toHit(Candidate candidate, Double threshold, Double rerankScore)
            throws RetrievalException {
        try {
            StoredFields storedFields = searcher.storedFields();
            Document document = storedFields.document(candidate.docId());
            String chunkId = required(document, Fields.S_CHUNK_ID, candidate.docId());
            String title = document.get(Fields.S_TITLE);
            String file = required(document, Fields.S_FILE, candidate.docId());
            String section = document.get(Fields.S_SECTION);
            int startLine = integer(document, Fields.S_START_LINE, candidate.docId());
            int endLine = integer(document, Fields.S_END_LINE, candidate.docId());
            String text = required(document, Fields.S_TEXT, candidate.docId());
            boolean synthetic = bool(document, Fields.S_SYNTHETIC, candidate.docId());

            if (verifyIntegrity) {
                Chunk chunk = chunksById.get(chunkId);
                if (chunk == null) {
                    throw new RetrievalException(RetrievalException.Kind.INTEGRITY,
                            "чанк " + chunkId + " найден в Lucene, но отсутствует в "
                                    + IndexFiles.CHUNKS_COPY + " (" + indexDir + ")");
                }
                checkSame("file", file, chunk.path(), chunkId);
                checkSame("title", title, chunk.title(), chunkId);
                checkSame("section", section, chunk.section(), chunkId);
                if (startLine != chunk.startLine() || endLine != chunk.endLine()) {
                    throw new RetrievalException(RetrievalException.Kind.INTEGRITY,
                            "чанк " + chunkId + ": строки в Lucene " + startLine + "-" + endLine
                                    + " не совпадают с chunks.jsonl " + chunk.startLine() + "-"
                                    + chunk.endLine());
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

            Double similarity = candidate.vectorSimilarity();
            boolean passes = threshold == null
                    || (similarity != null && similarity >= threshold);
            return new RetrievalHit(chunkId, file, section, title, text, startLine, endLine,
                    candidate.vectorScore(), similarity,
                    candidate.bm25Rank(), candidate.bm25Score(), candidate.vectorRank(),
                    candidate.rrfScoreOrNull(), rerankScore, passes);
        } catch (IOException e) {
            throw new RetrievalException(RetrievalException.Kind.INTEGRITY,
                    "ошибка чтения stored-полей Lucene " + indexDir + ": " + e.getMessage(), e);
        }
    }

    /**
     * Метаданные для heuristic rerank без построения hit: text/title/section
     * нужны только preTopK-кандидатам. Возвращает массив из трёх строк.
     */
    public String[] rerankFields(int docId) throws RetrievalException {
        try {
            Document document = searcher.storedFields().document(docId);
            return new String[]{
                    required(document, Fields.S_TEXT, docId),
                    document.get(Fields.S_TITLE),
                    document.get(Fields.S_SECTION)
            };
        } catch (IOException e) {
            throw new RetrievalException(RetrievalException.Kind.INTEGRITY,
                    "ошибка чтения stored-полей Lucene " + indexDir + ": " + e.getMessage(), e);
        }
    }

    private List<Candidate> toCandidates(TopDocs topDocs, boolean vector) throws RetrievalException {
        ScoreDoc[] scoreDocs = topDocs.scoreDocs;
        List<Candidate> candidates = new ArrayList<>(scoreDocs.length);
        try {
            StoredFields storedFields = searcher.storedFields();
            java.util.Set<String> seen = new java.util.HashSet<>();
            for (ScoreDoc scoreDoc : scoreDocs) {
                String chunkId = chunkIdOf(storedFields, scoreDoc.doc);
                if (!seen.add(chunkId)) {
                    throw new RetrievalException(RetrievalException.Kind.INTEGRITY,
                            "два Lucene-документа с одним chunk_id=" + chunkId
                                    + " в выдаче (" + indexDir + ")");
                }
                Candidate candidate = new Candidate(chunkId, scoreDoc.doc);
                if (vector) {
                    candidate.vectorScore((double) scoreDoc.score);
                } else {
                    candidate.bm25Score((double) scoreDoc.score);
                }
                candidates.add(candidate);
            }
        } catch (IOException e) {
            throw new RetrievalException(RetrievalException.Kind.INTEGRITY,
                    "ошибка чтения Lucene-индекса " + indexDir + ": " + e.getMessage(), e);
        }
        return candidates;
    }

    private static void assignRanks(List<Candidate> candidates, boolean vector) {
        for (int i = 0; i < candidates.size(); i++) {
            if (vector) {
                candidates.get(i).vectorRank(i + 1);
            } else {
                candidates.get(i).bm25Rank(i + 1);
            }
        }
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

    /** BM25-анализатор индекса; нужен тестам для независимого пересчёта rerank. */
    public Analyzer codeAnalyzer() {
        return codeAnalyzer;
    }

    @Override
    public String toString() {
        return "IndexRetriever[indexId=" + indexId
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
