package com.ilyalivingstone.aiadvent.day21.index;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.SerializationFeature;
import com.ilyalivingstone.aiadvent.day21.embed.EmbeddingCacheReader;
import com.ilyalivingstone.aiadvent.day21.embed.Vectors;
import com.ilyalivingstone.aiadvent.day21.io.JsonlReader;
import com.ilyalivingstone.aiadvent.day21.io.Sha256;
import com.ilyalivingstone.aiadvent.day21.model.Chunk;
import org.apache.lucene.analysis.Analyzer;
import org.apache.lucene.analysis.TokenStream;
import org.apache.lucene.analysis.tokenattributes.CharTermAttribute;
import org.apache.lucene.document.Document;
import org.apache.lucene.document.KnnFloatVectorField;
import org.apache.lucene.index.IndexableField;
import org.apache.lucene.index.LeafReaderContext;
import org.apache.lucene.search.IndexSearcher;
import org.apache.lucene.search.MatchAllDocsQuery;
import org.apache.lucene.search.Query;
import org.apache.lucene.search.TermQuery;
import org.apache.lucene.search.TopDocs;
import org.apache.lucene.index.Term;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.regex.Pattern;

/**
 * Независимая проверка каталога индекса.
 *
 * <p>Открывает Lucene заново и проверяет: {@code index-meta.json}, копию
 * чанков, обязательные stored-поля каждого документа, dim/норму векторов,
 * совпадение векторов Lucene с {@code vectors.bin}, а при наличии —
 * {@code vectors.jsonl}. Плюс контрольные поисковые запросы (match-all, BM25,
 * kNN), чтобы убедиться, что индекс реально читается и ищется. Не использует
 * {@code sufler info} и код сборки индекса.</p>
 */
public final class IndexVerifier {

    private static final ObjectMapper MAPPER = new ObjectMapper()
            .enable(SerializationFeature.ORDER_MAP_ENTRIES_BY_KEYS);
    private static final Pattern HEX_ID = Pattern.compile("^[0-9a-f]{16}$");
    private static final double NORM_TOLERANCE = 1e-2;

    private IndexVerifier() {
    }

    public record Check(String name, boolean passed, String detail) {
    }

    public record Report(
            boolean ok,
            int documents,
            int chunks,
            int dim,
            int vectorsJsonlRecords,
            List<Check> checks,
            List<String> failures,
            List<String> warnings) {

        public Map<String, Object> toMap() {
            Map<String, Object> map = new LinkedHashMap<>();
            map.put("schema_version", 1);
            map.put("tool", "java:index.verify-index");
            map.put("ok", ok);
            map.put("documents", documents);
            map.put("chunks", chunks);
            map.put("dim", dim);
            map.put("vectors_jsonl_records", vectorsJsonlRecords);
            List<Map<String, Object>> checkMaps = new ArrayList<>(checks.size());
            for (Check check : checks) {
                Map<String, Object> item = new LinkedHashMap<>();
                item.put("name", check.name());
                item.put("passed", check.passed());
                item.put("detail", check.detail());
                checkMaps.add(item);
            }
            map.put("checks", checkMaps);
            map.put("failures", failures);
            map.put("warnings", warnings);
            return map;
        }
    }

    public static Report verify(Path indexDir, Path chunksOverride, boolean requireExport) throws IOException,
            ChunkJsonlReader.ChunkFormatException {
        List<Check> checks = new ArrayList<>();
        List<String> failures = new ArrayList<>();
        List<String> warnings = new ArrayList<>();
        int vectorsJsonlRecords = 0;

        try (IndexSnapshot snapshot = IndexSnapshot.open(indexDir, chunksOverride)) {
            IndexMeta meta = snapshot.meta();
            List<ChunkJsonlReader.Entry> chunks = snapshot.chunks();
            List<IndexSnapshot.StoredDocument> documents = snapshot.documents();
            int numDocs = snapshot.reader().numDocs();

            // --- meta ------------------------------------------------------
            check(checks, failures, "meta.schemaVersion", meta.schemaVersion() == IndexMeta.SCHEMA_VERSION,
                    "schemaVersion=" + meta.schemaVersion());
            check(checks, failures, "meta.chunks", meta.chunks() == chunks.size(),
                    "meta.chunks=" + meta.chunks() + ", chunks=" + chunks.size());
            check(checks, failures, "meta.indexedDocuments", meta.indexedDocuments() == numDocs,
                    "meta.indexedDocuments=" + meta.indexedDocuments() + ", luceneDocs=" + numDocs);
            check(checks, failures, "meta.embedded+fromCache",
                    meta.embedded() + meta.fromCache() == meta.chunks(),
                    "embedded=" + meta.embedded() + ", fromCache=" + meta.fromCache()
                            + ", chunks=" + meta.chunks());
            check(checks, failures, "meta.dim", meta.dim() > 0, "dim=" + meta.dim());
            check(checks, failures, "meta.embedder", meta.embedder() != null && !meta.embedder().isBlank(),
                    "embedder=" + meta.embedder());
            check(checks, failures, "meta.embeddingContext",
                    EmbeddingContext.VERSION.equals(meta.embeddingContext()),
                    "embeddingContext=" + meta.embeddingContext() + ", expected=" + EmbeddingContext.VERSION);
            check(checks, failures, "meta.maxTokens", meta.maxTokens() == 512,
                    "maxTokens=" + meta.maxTokens());
            check(checks, failures, "meta.batchSize", meta.batchSize() == 8,
                    "batchSize=" + meta.batchSize());
            check(checks, failures, "meta.pooling", "cls".equals(meta.pooling()), "pooling=" + meta.pooling());
            check(checks, failures, "meta.normalize", "l2".equals(meta.normalize()), "normalize=" + meta.normalize());
            check(checks, failures, "meta.cacheKeyPrefix", EmbeddingContext.CACHE_KEY_PREFIX.equals(meta.cacheKeyPrefix()),
                    "cacheKeyPrefix=" + meta.cacheKeyPrefix());
            check(checks, failures, "meta.strategy",
                    "structured".equals(meta.strategy()) || "fixed".equals(meta.strategy()),
                    "strategy=" + meta.strategy());

            // --- копия чанков ----------------------------------------------
            Path chunksFile = meta.chunksCopy() == null ? IndexFiles.chunksCopy(indexDir)
                    : resolve(indexDir, meta.chunksCopy());
            boolean chunksPresent = Files.isRegularFile(chunksFile);
            check(checks, failures, "chunks.file", chunksPresent, chunksFile.toString());
            String chunksSha = chunksPresent ? Sha256.ofFile(chunksFile) : null;
            check(checks, failures, "chunks.sha256",
                    chunksSha != null && chunksSha.equals(meta.chunksSha256()),
                    "actual=" + chunksSha + ", meta=" + meta.chunksSha256());
            Set<String> chunkIds = new LinkedHashSet<>();
            List<String> duplicateChunkIds = new ArrayList<>();
            int syntheticChunks = 0;
            String strategy = null;
            for (ChunkJsonlReader.Entry entry : chunks) {
                Chunk chunk = entry.chunk();
                if (!chunkIds.add(chunk.id())) {
                    duplicateChunkIds.add(chunk.id());
                }
                if (chunk.synthetic()) {
                    syntheticChunks++;
                }
                if (strategy == null) {
                    strategy = chunk.strategy();
                }
                List<String> problems = validateChunk(entry);
                if (!problems.isEmpty()) {
                    failures.add("chunk " + entry.lineNumber() + " (" + chunk.id() + "): "
                            + String.join("; ", problems));
                }
            }
            check(checks, failures, "chunks.uniqueIds", duplicateChunkIds.isEmpty(),
                    duplicateChunkIds.isEmpty() ? chunks.size() + " unique ids"
                            : duplicateChunkIds.size() + " duplicates");
            check(checks, failures, "chunks.strategy", meta.strategy() != null && meta.strategy().equals(strategy),
                    "chunks=" + strategy + ", meta=" + meta.strategy());

            // --- stored-поля документов ------------------------------------
            Set<String> docIds = new LinkedHashSet<>();
            List<String> duplicateDocIds = new ArrayList<>();
            int syntheticDocs = 0;
            List<String> missingFields = new ArrayList<>();
            List<String> badDocs = new ArrayList<>();
            for (IndexSnapshot.StoredDocument stored : documents) {
                Document document = stored.document();
                for (String field : Fields.MANDATORY_STORED) {
                    if (document.getField(field) == null) {
                        missingFields.add("doc " + stored.docId() + " без " + field);
                    }
                }
                String id = stringField(document, Fields.S_CHUNK_ID);
                if (id == null) {
                    badDocs.add("doc " + stored.docId() + ": нет s_chunk_id");
                    continue;
                }
                if (!docIds.add(id)) {
                    duplicateDocIds.add(id);
                }
                List<String> problems = validateDocument(document, stored.docId(), meta);
                if (!problems.isEmpty()) {
                    badDocs.addAll(problems);
                }
                if (Boolean.parseBoolean(stringField(document, Fields.S_SYNTHETIC))) {
                    syntheticDocs++;
                }
            }
            check(checks, failures, "docs.mandatoryStoredFields", missingFields.isEmpty(),
                    missingFields.isEmpty() ? "all " + documents.size() + " documents have mandatory fields"
                            : missingFields.size() + " missing field(s): " + first(missingFields, 5));
            check(checks, failures, "docs.fields", badDocs.isEmpty(),
                    badDocs.isEmpty() ? "stored metadata valid" : badDocs.size() + " problem(s): " + first(badDocs, 5));
            check(checks, failures, "docs.uniqueChunkIds", duplicateDocIds.isEmpty(),
                    duplicateDocIds.isEmpty() ? docIds.size() + " unique stored ids"
                            : duplicateDocIds.size() + " duplicates");
            check(checks, failures, "docs.idsMatchChunks", docIds.equals(chunkIds),
                    "docs=" + docIds.size() + ", chunks=" + chunkIds.size()
                            + ", onlyDocs=" + difference(docIds, chunkIds)
                            + ", onlyChunks=" + difference(chunkIds, docIds));
            check(checks, failures, "docs.synthetic", syntheticDocs == syntheticChunks,
                    "synthetic docs=" + syntheticDocs + ", chunks=" + syntheticChunks);

            // --- векторы в Lucene ------------------------------------------
            check(checks, failures, "lucene.vectorDim", snapshot.vectorDim() == meta.dim(),
                    "luceneDim=" + snapshot.vectorDim() + ", metaDim=" + meta.dim());
            Map<Integer, String> chunkIdsByDoc = snapshot.chunkIdsByDoc();
            List<String> vectorProblems = new ArrayList<>();
            for (IndexSnapshot.StoredDocument stored : documents) {
                String id = chunkIdsByDoc.get(stored.docId());
                float[] vector = snapshot.luceneVectors().get(stored.docId());
                if (id == null) {
                    continue;
                }
                if (vector == null) {
                    vectorProblems.add("doc " + stored.docId() + " (" + id + ") без vector");
                    continue;
                }
                if (vector.length != meta.dim()) {
                    vectorProblems.add("doc " + stored.docId() + " (" + id + ") dim=" + vector.length);
                }
                if (!Vectors.finite(vector)) {
                    vectorProblems.add("doc " + stored.docId() + " (" + id + ") NaN/Infinity");
                }
                double norm = Vectors.norm(vector);
                if (Math.abs(norm - 1.0) > NORM_TOLERANCE) {
                    vectorProblems.add("doc " + stored.docId() + " (" + id + ") norm=" + norm);
                }
            }
            check(checks, failures, "lucene.vectors", vectorProblems.isEmpty(),
                    vectorProblems.isEmpty() ? documents.size() + " vectors, dim=" + meta.dim()
                            : vectorProblems.size() + " problem(s): " + first(vectorProblems, 5));

            // --- бинарный кэш ---------------------------------------------
            EmbeddingCacheReader.Report cache = snapshot.cache();
            check(checks, failures, "cache.present", cache != null,
                    cache == null ? "cache unreadable: "
                            + (snapshot.cacheError() == null ? snapshot.cacheFile() : snapshot.cacheError())
                            : snapshot.cacheFile().toString());
            if (cache != null) {
                check(checks, failures, "cache.dim", cache.dim() == meta.dim(),
                        "cacheDim=" + cache.dim() + ", metaDim=" + meta.dim());
                check(checks, failures, "cache.declaredCount", cache.declaredCount() == cache.records(),
                        "declared=" + cache.declaredCount() + ", records=" + cache.records());
                check(checks, failures, "cache.uniqueKeys", cache.duplicateKeys().isEmpty(),
                        cache.duplicateKeys().isEmpty() ? cache.uniqueKeys().size() + " unique keys"
                                : cache.duplicateKeys().size() + " duplicate key(s)");
                check(checks, failures, "cache.trailingBytes", cache.trailingBytes() == 0,
                        "trailingBytes=" + cache.trailingBytes());
                check(checks, failures, "cache.sha256",
                        meta.cacheSha256() == null || meta.cacheSha256().equals(cache.sha256()),
                        "actual=" + cache.sha256() + ", meta=" + meta.cacheSha256());
                String prefix = meta.cacheKeyPrefix() == null ? EmbeddingContext.CACHE_KEY_PREFIX
                        : meta.cacheKeyPrefix();
                Map<String, float[]> cacheVectors = new LinkedHashMap<>();
                List<String> unrecognized = new ArrayList<>();
                for (EmbeddingCacheReader.Entry entry : cache.entries()) {
                    if (entry.key().startsWith(prefix)) {
                        cacheVectors.put(entry.key().substring(prefix.length()), entry.vector());
                    } else {
                        unrecognized.add(entry.key());
                    }
                }
                Set<String> expected = new LinkedHashSet<>(chunkIds);
                check(checks, failures, "cache.keysMatchChunks", cacheVectors.keySet().equals(expected),
                        "cache=" + cacheVectors.size() + ", chunks=" + expected.size()
                                + ", onlyCache=" + difference(cacheVectors.keySet(), expected)
                                + ", onlyChunks=" + difference(expected, cacheVectors.keySet()));
                check(checks, failures, "cache.unrecognizedKeys", unrecognized.isEmpty(),
                        unrecognized.isEmpty() ? "0 unrecognized" : unrecognized.size() + ": " + first(unrecognized, 5));
                List<String> cacheMismatch = new ArrayList<>();
                for (Map.Entry<Integer, String> entry : chunkIdsByDoc.entrySet()) {
                    float[] luceneVector = snapshot.luceneVectors().get(entry.getKey());
                    float[] cacheVector = cacheVectors.get(entry.getValue());
                    if (luceneVector != null && cacheVector != null
                            && !Arrays.equals(luceneVector, cacheVector)) {
                        cacheMismatch.add(entry.getValue());
                    }
                }
                check(checks, failures, "cache.vectorsMatchLucene", cacheMismatch.isEmpty(),
                        cacheMismatch.isEmpty() ? "all cache vectors equal Lucene"
                                : cacheMismatch.size() + " mismatch(es): " + first(cacheMismatch, 5));
            }

            // --- vectors.jsonl --------------------------------------------
            Path vectorsFile = IndexFiles.vectors(indexDir);
            if (Files.isRegularFile(vectorsFile)) {
                List<JsonNode> rows;
                try {
                    rows = JsonlReader.readObjects(vectorsFile);
                } catch (IOException e) {
                    rows = List.of();
                    failures.add("vectors.jsonl не читается: " + e.getMessage());
                }
                vectorsJsonlRecords = rows.size();
                Map<String, float[]> luceneById = new LinkedHashMap<>();
                for (Map.Entry<Integer, String> entry : chunkIdsByDoc.entrySet()) {
                    luceneById.put(entry.getValue(), snapshot.luceneVectors().get(entry.getKey()));
                }
                List<String> problems = validateVectorsJsonl(rows, chunkIds, luceneById, meta);
                check(checks, failures, "export.vectorsJsonl", problems.isEmpty(),
                        problems.isEmpty() ? rows.size() + " rows match Lucene"
                                : problems.size() + " problem(s): " + first(problems, 5));
            } else if (requireExport) {
                failures.add("нет " + vectorsFile + " (--require-export)");
                check(checks, failures, "export.vectorsJsonl", false, "missing");
            } else {
                warnings.add("vectors.jsonl отсутствует: выполните export-vectors для полной проверки");
                check(checks, failures, "export.vectorsJsonl", true, "missing (not required)");
            }

            // --- поисковая проверка ---------------------------------------
            verifySearch(snapshot, checks, failures, warnings);

            boolean ok = failures.isEmpty();
            return new Report(ok, numDocs, chunks.size(), meta.dim(), vectorsJsonlRecords,
                    List.copyOf(checks), List.copyOf(failures), List.copyOf(warnings));
        }
    }

    private static List<String> validateChunk(ChunkJsonlReader.Entry entry) {
        Chunk chunk = entry.chunk();
        List<String> problems = new ArrayList<>();
        if (chunk.source() == null) {
            problems.add("нет source");
        }
        if (chunk.title() == null || chunk.title().isBlank()) {
            problems.add("нет title");
        }
        if (chunk.section() == null || chunk.section().isBlank()) {
            problems.add("нет section");
        }
        if (chunk.strategy() == null) {
            problems.add("нет strategy");
        }
        if (chunk.synthetic()) {
            if (chunk.syntheticReason() == null || chunk.syntheticReason().isBlank()) {
                problems.add("synthetic без synthetic_reason");
            }
            if (chunk.exactSlice()) {
                problems.add("synthetic с offsets");
            }
        } else if (!chunk.exactSlice()) {
            problems.add("не-synthetic без offsets");
        }
        return problems;
    }

    private static List<String> validateDocument(Document document, int docId, IndexMeta meta) {
        List<String> problems = new ArrayList<>();
        String prefix = "doc " + docId;
        String id = stringField(document, Fields.S_CHUNK_ID);
        if (id == null || !HEX_ID.matcher(id).matches()) {
            problems.add(prefix + ": s_chunk_id не 16-hex: " + id);
        }
        String source = stringField(document, Fields.S_SOURCE);
        if (source == null || !Chunk.SOURCE_TYPES.contains(source)) {
            problems.add(prefix + ": s_source=" + source);
        }
        String title = stringField(document, Fields.S_TITLE);
        if (title == null || title.isBlank()) {
            problems.add(prefix + ": пустой s_title");
        }
        String file = stringField(document, Fields.S_FILE);
        if (file == null || !isSafeRelativePath(file)) {
            problems.add(prefix + ": s_file не relative POSIX: " + file);
        }
        String section = stringField(document, Fields.S_SECTION);
        if (section == null || section.isBlank()) {
            problems.add(prefix + ": пустой s_section");
        }
        String strategy = stringField(document, Fields.S_STRATEGY);
        if (strategy == null || !Chunk.STRATEGIES.contains(strategy)) {
            problems.add(prefix + ": s_strategy=" + strategy);
        } else if (meta.strategy() != null && !meta.strategy().equals(strategy)) {
            problems.add(prefix + ": s_strategy=" + strategy + " != meta " + meta.strategy());
        }
        String type = stringField(document, Fields.S_TYPE);
        if (type == null || !Chunk.TYPES.contains(type)) {
            problems.add(prefix + ": s_type=" + type);
        }
        String syntheticValue = stringField(document, Fields.S_SYNTHETIC);
        if (!"true".equals(syntheticValue) && !"false".equals(syntheticValue)) {
            problems.add(prefix + ": s_synthetic=" + syntheticValue);
        } else {
            boolean synthetic = Boolean.parseBoolean(syntheticValue);
            Integer startChar = intField(document, Fields.S_START_CHAR);
            Integer endChar = intField(document, Fields.S_END_CHAR);
            if (synthetic && (startChar != null || endChar != null)) {
                problems.add(prefix + ": synthetic с offsets");
            }
            if (!synthetic && (startChar == null || endChar == null)) {
                problems.add(prefix + ": non-synthetic без offsets");
            }
            if (startChar != null && endChar != null && endChar < startChar) {
                problems.add(prefix + ": endChar < startChar");
            }
            String reason = stringField(document, Fields.S_SYNTHETIC_REASON);
            if (synthetic && (reason == null || reason.isBlank())) {
                problems.add(prefix + ": synthetic без reason");
            }
        }
        String exactValue = stringField(document, Fields.S_EXACT_SLICE);
        if (!"true".equals(exactValue) && !"false".equals(exactValue)) {
            problems.add(prefix + ": s_exact_slice=" + exactValue);
        } else if ("true".equals(syntheticValue) && "true".equals(exactValue)) {
            problems.add(prefix + ": synthetic с exact_slice=true");
        }
        Integer startLine = intField(document, Fields.S_START_LINE);
        Integer endLine = intField(document, Fields.S_END_LINE);
        if (startLine == null || endLine == null || startLine < 1 || endLine < startLine) {
            problems.add(prefix + ": плохой диапазон строк " + startLine + "-" + endLine);
        }
        String text = stringField(document, Fields.S_TEXT);
        if (text == null || text.isEmpty()) {
            problems.add(prefix + ": пустой s_text");
        } else {
            Integer chars = intField(document, Fields.S_CHARS);
            if (chars == null || chars != text.length()) {
                problems.add(prefix + ": s_chars=" + chars + " != text.length=" + text.length());
            }
        }
        return problems;
    }

    private static List<String> validateVectorsJsonl(List<JsonNode> rows, Set<String> chunkIds,
                                                     Map<String, float[]> luceneById, IndexMeta meta) {
        List<String> problems = new ArrayList<>();
        if (rows.size() != chunkIds.size()) {
            problems.add("records=" + rows.size() + " != chunks=" + chunkIds.size());
        }
        Set<String> rowIds = new LinkedHashSet<>();
        for (int i = 0; i < rows.size(); i++) {
            JsonNode row = rows.get(i);
            String id = row.path("chunk_id").asText(null);
            if (id == null || !rowIds.add(id)) {
                problems.add("row " + (i + 1) + ": пустой/дублирующийся chunk_id " + id);
                continue;
            }
            if (!chunkIds.contains(id)) {
                problems.add("row " + (i + 1) + ": chunk_id " + id + " отсутствует в chunks");
            }
            if (row.path("dim").asInt(0) != meta.dim()) {
                problems.add("row " + (i + 1) + ": dim=" + row.path("dim").asInt(0));
            }
            JsonNode vectorNode = row.path("vector");
            if (!vectorNode.isArray() || vectorNode.size() != meta.dim()) {
                problems.add("row " + (i + 1) + ": vector.size=" + vectorNode.size());
                continue;
            }
            float[] vector = new float[vectorNode.size()];
            for (int j = 0; j < vector.length; j++) {
                vector[j] = (float) vectorNode.get(j).asDouble();
            }
            if (!Vectors.finite(vector)) {
                problems.add("row " + (i + 1) + ": NaN/Infinity");
            }
            float[] lucene = luceneById.get(id);
            if (lucene == null) {
                problems.add("row " + (i + 1) + ": нет вектора в Lucene для " + id);
            } else if (!Arrays.equals(lucene, vector)) {
                problems.add("row " + (i + 1) + ": vector != Lucene для " + id);
            }
        }
        return problems;
    }

    private static void verifySearch(IndexSnapshot snapshot, List<Check> checks, List<String> failures,
                                     List<String> warnings) {
        try {
            IndexSearcher searcher = new IndexSearcher(snapshot.reader());
            int all = searcher.count(new MatchAllDocsQuery());
            check(checks, failures, "search.matchAll", all == snapshot.reader().numDocs(),
                    "matchAll=" + all + ", numDocs=" + snapshot.reader().numDocs());

            if (!snapshot.luceneVectors().isEmpty()) {
                float[] probe = snapshot.luceneVectors().values().iterator().next();
                Query query = KnnFloatVectorField.newVectorQuery(Fields.VECTOR, probe, 1);
                TopDocs top = searcher.search(query, 1);
                boolean ok = top.scoreDocs.length == 1 && top.scoreDocs[0].score > 0.99f;
                check(checks, failures, "search.knn", ok,
                        "topScore=" + (top.scoreDocs.length == 1 ? top.scoreDocs[0].score : "none"));
            } else {
                warnings.add("нет векторов: kNN-проверка пропущена");
            }

            String title = null;
            for (IndexSnapshot.StoredDocument stored : snapshot.documents()) {
                title = stringField(stored.document(), Fields.S_TITLE);
                if (title != null && !title.isBlank()) {
                    break;
                }
            }
            if (title != null) {
                String term = firstTerm(title);
                if (term != null) {
                    int hits = searcher.count(new TermQuery(new Term(Fields.TITLE, term)));
                    check(checks, failures, "search.bm25", hits > 0,
                            "term=" + term + ", hits=" + hits);
                } else {
                    warnings.add("не удалось выбрать терм из title для BM25-проверки");
                }
            }

            for (LeafReaderContext context : snapshot.reader().leaves()) {
                context.reader().checkIntegrity();
            }
            check(checks, failures, "lucene.integrity", true, "leaves=" + snapshot.reader().leaves().size());
        } catch (IOException | RuntimeException e) {
            check(checks, failures, "search.readable", false, e.getMessage());
        }
    }

    private static String firstTerm(String title) {
        try (Analyzer analyzer = Analyzers.code(); TokenStream stream = analyzer.tokenStream(Fields.TITLE, title)) {
            CharTermAttribute attribute = stream.addAttribute(CharTermAttribute.class);
            stream.reset();
            while (stream.incrementToken()) {
                String term = attribute.toString();
                if (term.length() >= 3) {
                    return term;
                }
            }
            stream.end();
        } catch (IOException e) {
            return null;
        }
        return null;
    }

    private static void check(List<Check> checks, List<String> failures, String name, boolean passed, String detail) {
        checks.add(new Check(name, passed, detail));
        if (!passed) {
            failures.add(name + ": " + detail);
        }
    }

    private static String stringField(Document document, String name) {
        IndexableField field = document.getField(name);
        if (field == null) {
            return null;
        }
        return field.stringValue();
    }

    private static Integer intField(Document document, String name) {
        IndexableField field = document.getField(name);
        if (field == null) {
            return null;
        }
        if (field.numericValue() != null) {
            return field.numericValue().intValue();
        }
        try {
            return Integer.parseInt(field.stringValue());
        } catch (NumberFormatException e) {
            return null;
        }
    }

    private static boolean isSafeRelativePath(String path) {
        if (path.isBlank() || path.startsWith("/") || path.contains("\\")
                || path.contains("\n") || path.contains("\r")) {
            return false;
        }
        for (String segment : path.split("/", -1)) {
            if (segment.isEmpty() || segment.equals(".") || segment.equals("..")) {
                return false;
            }
        }
        return true;
    }

    private static Path resolve(Path base, String value) {
        Path path = Path.of(value);
        return path.isAbsolute() ? path : base.resolve(path);
    }

    private static List<String> difference(Set<String> left, Set<String> right) {
        List<String> result = new ArrayList<>();
        for (String value : left) {
            if (!right.contains(value)) {
                result.add(value);
            }
        }
        result.sort(String::compareTo);
        return result.size() > 5 ? result.subList(0, 5) : result;
    }

    private static String first(List<String> values, int limit) {
        return String.join("; ", values.subList(0, Math.min(limit, values.size())));
    }

    /** Записывает JSON-отчёт проверки (для интегратора). */
    public static void writeReport(Report report, Path file) throws IOException {
        Path parent = file.toAbsolutePath().getParent();
        if (parent != null) {
            Files.createDirectories(parent);
        }
        MAPPER.writerWithDefaultPrettyPrinter().writeValue(file.toFile(), report.toMap());
    }
}
