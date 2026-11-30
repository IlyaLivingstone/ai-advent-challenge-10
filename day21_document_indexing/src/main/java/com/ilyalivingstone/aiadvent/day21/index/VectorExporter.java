package com.ilyalivingstone.aiadvent.day21.index;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.SerializationFeature;
import com.ilyalivingstone.aiadvent.day21.embed.EmbeddingCacheReader;
import com.ilyalivingstone.aiadvent.day21.io.Json;
import com.ilyalivingstone.aiadvent.day21.io.Sha256;
import com.ilyalivingstone.aiadvent.day21.model.Chunk;

import java.io.BufferedWriter;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;

/**
 * Детерминированный экспорт векторов из Lucene в {@code vectors.jsonl}.
 *
 * <p>Источник истины — HNSW-поле {@link Fields#VECTOR} в Lucene; бинарный кэш
 * {@code vectors.bin} читается независимо и сверяется с Lucene. Diagnostics
 * фиксируют факты по чанкам, кэшу, Lucene и самому экспорту; в strict-режиме
 * любое расхождение становится ошибкой (exit code 3 у CLI).</p>
 */
public final class VectorExporter {

    private static final ObjectMapper MAPPER = new ObjectMapper()
            .enable(SerializationFeature.ORDER_MAP_ENTRIES_BY_KEYS);

    private VectorExporter() {
    }

    /** Параметры экспорта; {@code null} означает значение по умолчанию. */
    public record Options(
            Path indexDir,
            Path chunksFile,
            Path out,
            Path diagnostics,
            boolean strict,
            boolean includeUnmatched,
            String sort) {
    }

    public record Result(
            int records,
            int dim,
            Path out,
            Path diagnostics,
            String sha256,
            List<String> strictIssues,
            List<String> warnings,
            List<String> errors) {
    }

    public static Result export(Options options) throws IOException, ChunkJsonlReader.ChunkFormatException {
        Path indexDir = options.indexDir();
        Path out = options.out() != null ? options.out() : IndexFiles.vectors(indexDir);
        Path diagnostics = options.diagnostics() != null ? options.diagnostics() : IndexFiles.diagnostics(indexDir);
        String sort = options.sort() == null ? "chunks" : options.sort();
        if (!sort.equals("chunks") && !sort.equals("id")) {
            throw new IllegalArgumentException("--sort должен быть chunks или id, а не " + sort);
        }

        try (IndexSnapshot snapshot = IndexSnapshot.open(indexDir, options.chunksFile())) {
            IndexMeta meta = snapshot.meta();
            if (!meta.hasEmbeddings() || meta.dim() <= 0) {
                throw new IOException("в индексе нет эмбеддингов (dim=" + meta.dim()
                        + ", embedder=" + meta.embedder() + ")");
            }
            List<String> strictIssues = new ArrayList<>();
            List<String> warnings = new ArrayList<>();
            List<String> errors = new ArrayList<>();

            List<ChunkJsonlReader.Entry> chunkEntries = snapshot.chunks();
            List<String> chunkIds = new ArrayList<>(chunkEntries.size());
            Set<String> seenIds = new LinkedHashSet<>();
            List<String> duplicateChunkIds = new ArrayList<>();
            for (ChunkJsonlReader.Entry entry : chunkEntries) {
                String id = entry.chunk().id();
                if (!seenIds.add(id)) {
                    duplicateChunkIds.add(id);
                }
                chunkIds.add(id);
            }

            Map<Integer, String> docIds = snapshot.chunkIdsByDoc();
            Map<String, float[]> luceneById = new LinkedHashMap<>();
            List<String> duplicateLuceneIds = new ArrayList<>();
            for (Map.Entry<Integer, String> entry : docIds.entrySet()) {
                if (luceneById.putIfAbsent(entry.getValue(), snapshot.luceneVectors().get(entry.getKey())) != null) {
                    duplicateLuceneIds.add(entry.getValue());
                }
            }

            String prefix = meta.cacheKeyPrefix() == null
                    ? EmbeddingContext.CACHE_KEY_PREFIX : meta.cacheKeyPrefix();
            Map<String, float[]> cacheById = new LinkedHashMap<>();
            List<String> cacheOnly = new ArrayList<>();
            List<String> unrecognized = new ArrayList<>();
            List<String> duplicateCacheKeys = new ArrayList<>();
            Map<String, Integer> observedFamilies = new TreeMap<>();
            EmbeddingCacheReader.Report cache = snapshot.cache();
            if (cache == null) {
                strictIssues.add("нет/не читается vectors.bin: "
                        + (snapshot.cacheError() == null ? snapshot.cacheFile() : snapshot.cacheError()));
            } else {
                duplicateCacheKeys.addAll(cache.duplicateKeys());
                if (cache.trailingBytes() > 0) {
                    warnings.add("в кэше " + cache.trailingBytes() + " хвостовых байт");
                }
                if (cache.dim() != meta.dim()) {
                    strictIssues.add("dim кэша " + cache.dim() + " != dim индекса " + meta.dim());
                }
                for (EmbeddingCacheReader.Entry entry : cache.entries()) {
                    String key = entry.key();
                    String family = key.contains(":") ? key.substring(0, key.indexOf(':')) : "<no-colon>";
                    observedFamilies.merge(family, 1, Integer::sum);
                    if (key.startsWith(prefix)) {
                        cacheById.put(key.substring(prefix.length()), entry.vector());
                    } else {
                        unrecognized.add(key);
                    }
                }
                for (String id : cacheById.keySet()) {
                    if (!seenIds.contains(id)) {
                        cacheOnly.add(id);
                    }
                }
            }

            if (!duplicateChunkIds.isEmpty()) {
                strictIssues.add(duplicateChunkIds.size() + " duplicate chunk id(s)");
            }
            if (!duplicateLuceneIds.isEmpty()) {
                strictIssues.add(duplicateLuceneIds.size() + " duplicate s_chunk_id in Lucene");
            }
            if (!unrecognized.isEmpty()) {
                strictIssues.add(unrecognized.size() + " unrecognised cache key(s)");
            }
            if (!cacheOnly.isEmpty()) {
                strictIssues.add(cacheOnly.size() + " cache-only key(s)");
            }
            if (snapshot.vectorDim() != meta.dim()) {
                strictIssues.add("Lucene vector dim " + snapshot.vectorDim() + " != meta dim " + meta.dim());
            }
            if (meta.embedded() + meta.fromCache() != meta.chunks()) {
                strictIssues.add("meta embedded+fromCache=" + (meta.embedded() + meta.fromCache())
                        + " != chunks=" + meta.chunks());
            }

            List<String> order = new ArrayList<>(chunkIds);
            if (sort.equals("id")) {
                order.sort(Comparator.naturalOrder());
            }
            List<String> missingVectors = new ArrayList<>();
            List<String> missingLucene = new ArrayList<>();
            List<String> mismatched = new ArrayList<>();
            List<String[]> rows = new ArrayList<>(order.size());
            for (String id : order) {
                float[] luceneVector = luceneById.get(id);
                float[] cacheVector = cacheById.get(id);
                if (luceneVector == null) {
                    missingLucene.add(id);
                }
                if (cacheVector == null) {
                    missingVectors.add(id);
                }
                float[] vector = luceneVector != null ? luceneVector : cacheVector;
                if (vector == null) {
                    strictIssues.add("чанк " + id + " без вектора");
                    continue;
                }
                if (luceneVector != null && cacheVector != null && !java.util.Arrays.equals(luceneVector, cacheVector)) {
                    mismatched.add(id);
                    strictIssues.add("вектор чанка " + id + " в Lucene не совпадает с кэшем");
                }
                if (vector.length != meta.dim()) {
                    strictIssues.add("чанк " + id + " имеет dim " + vector.length + " вместо " + meta.dim());
                    continue;
                }
                rows.add(new String[]{id, formatVector(vector)});
            }
            if (!missingLucene.isEmpty()) {
                strictIssues.add(missingLucene.size() + " chunk(s) without Lucene vector");
            }
            if (!missingVectors.isEmpty()) {
                strictIssues.add(missingVectors.size() + " chunk(s) without cache vector");
            }
            if (!duplicateCacheKeys.isEmpty()) {
                strictIssues.add(duplicateCacheKeys.size() + " duplicate cache key record(s)");
            }

            if (options.includeUnmatched()) {
                List<String> extra = new ArrayList<>(cacheOnly);
                extra.sort(Comparator.naturalOrder());
                for (String id : extra) {
                    float[] vector = cacheById.get(id);
                    if (vector != null && vector.length == meta.dim()) {
                        rows.add(new String[]{id, formatVector(vector)});
                    }
                }
            }

            Path outParent = out.toAbsolutePath().getParent();
            if (outParent != null) {
                Files.createDirectories(outParent);
            }
            try (BufferedWriter writer = Files.newBufferedWriter(out, StandardCharsets.UTF_8)) {
                for (String[] row : rows) {
                    writer.write("{\"chunk_id\":");
                    writer.write(Json.quote(row[0]));
                    writer.write(",\"dim\":");
                    writer.write(Integer.toString(meta.dim()));
                    writer.write(",\"vector\":[");
                    writer.write(row[1]);
                    writer.write("]}");
                    writer.newLine();
                }
            }
            String outSha = Sha256.ofFile(out);

            Map<String, Object> diagnosticsMap = new LinkedHashMap<>();
            diagnosticsMap.put("schema_version", 1);
            diagnosticsMap.put("tool", "java:index.export-vectors");
            diagnosticsMap.put("strict", options.strict());
            diagnosticsMap.put("index", indexFacts(snapshot));
            diagnosticsMap.put("chunks", chunkFacts(snapshot, chunkIds, duplicateChunkIds));
            diagnosticsMap.put("cache", cacheFacts(snapshot));
            Map<String, Object> keyMapping = new LinkedHashMap<>();
            keyMapping.put("expected_prefix", prefix);
            keyMapping.put("observed_records", observedFamilies);
            keyMapping.put("selected", rows.size());
            keyMapping.put("cache_only", cacheOnly);
            keyMapping.put("missing_vectors", missingVectors);
            keyMapping.put("missing_lucene_vectors", missingLucene);
            keyMapping.put("duplicate_chunk_ids", duplicateChunkIds);
            keyMapping.put("unrecognized", unrecognized);
            keyMapping.put("ambiguous", List.of());
            keyMapping.put("mismatched_vectors", mismatched);
            diagnosticsMap.put("key_mapping", keyMapping);
            Map<String, Object> exportFacts = new LinkedHashMap<>();
            exportFacts.put("path", out.toString());
            exportFacts.put("sha256", outSha);
            exportFacts.put("records", rows.size());
            exportFacts.put("dim", meta.dim());
            exportFacts.put("sort", sort);
            exportFacts.put("include_unmatched", options.includeUnmatched());
            diagnosticsMap.put("export", exportFacts);
            diagnosticsMap.put("strict_issues", strictIssues);
            diagnosticsMap.put("warnings", warnings);
            diagnosticsMap.put("errors", errors);

            Path diagnosticsParent = diagnostics.toAbsolutePath().getParent();
            if (diagnosticsParent != null) {
                Files.createDirectories(diagnosticsParent);
            }
            MAPPER.writerWithDefaultPrettyPrinter().writeValue(diagnostics.toFile(), diagnosticsMap);
            return new Result(rows.size(), meta.dim(), out, diagnostics, outSha,
                    List.copyOf(strictIssues), List.copyOf(warnings), List.copyOf(errors));
        }
    }

    private static Map<String, Object> indexFacts(IndexSnapshot snapshot) {
        Map<String, Object> facts = new LinkedHashMap<>();
        facts.put("path", snapshot.indexDir().toString());
        facts.put("lucene_documents", snapshot.reader().numDocs());
        facts.put("lucene_max_doc", snapshot.reader().maxDoc());
        facts.put("lucene_dim", snapshot.vectorDim());
        facts.put("meta", snapshot.meta().toMap());
        return facts;
    }

    private static Map<String, Object> chunkFacts(IndexSnapshot snapshot, List<String> chunkIds,
                                                  List<String> duplicateChunkIds) {
        Map<String, Object> facts = new LinkedHashMap<>();
        Path chunksFile = null;
        if (snapshot.meta().chunksCopy() != null) {
            chunksFile = Path.of(snapshot.meta().chunksCopy());
            if (!chunksFile.isAbsolute()) {
                chunksFile = snapshot.indexDir().resolve(chunksFile).normalize();
            }
        }
        facts.put("path", chunksFile == null ? null : chunksFile.toString());
        try {
            facts.put("sha256", chunksFile != null && Files.isRegularFile(chunksFile)
                    ? Sha256.ofFile(chunksFile) : null);
        } catch (IOException e) {
            facts.put("sha256", null);
        }
        facts.put("records", snapshot.chunks().size());
        facts.put("unique_ids", new LinkedHashSet<>(chunkIds).size());
        facts.put("duplicates", duplicateChunkIds);
        return facts;
    }

    private static Map<String, Object> cacheFacts(IndexSnapshot snapshot) {
        Map<String, Object> facts = new LinkedHashMap<>();
        EmbeddingCacheReader.Report cache = snapshot.cache();
        facts.put("path", snapshot.cacheFile().toString());
        if (cache == null) {
            facts.put("readable", false);
            facts.put("error", snapshot.cacheError());
            return facts;
        }
        facts.put("readable", true);
        facts.put("sha256", cache.sha256());
        facts.put("size", cache.size());
        facts.put("magic", String.format("0x%08X", cache.magic()));
        facts.put("version", cache.version());
        facts.put("dim", cache.dim());
        facts.put("declared_count", cache.declaredCount());
        facts.put("records", cache.records());
        facts.put("unique_keys", cache.uniqueKeys().size());
        facts.put("duplicate_keys", cache.duplicateKeys());
        facts.put("trailing_bytes", cache.trailingBytes());
        facts.put("warnings", cache.warnings());
        return facts;
    }

    /**
     * Форматирует float так же, как Python {@code repr} для float32-значения:
     * кратчайшее десятичное представление double. Это делает {@code vectors.jsonl}
     * побайтово воспроизводимым независимо от локали.
     */
    static String formatVector(float[] vector) {
        StringBuilder sb = new StringBuilder(vector.length * 14);
        for (int i = 0; i < vector.length; i++) {
            if (i > 0) {
                sb.append(',');
            }
            sb.append(formatFloat(vector[i]));
        }
        return sb.toString();
    }

    static String formatFloat(float value) {
        if (value == 0f) {
            return (Float.floatToRawIntBits(value) == Float.floatToRawIntBits(-0.0f)) ? "-0.0" : "0.0";
        }
        return Double.toString((double) value);
    }
}
