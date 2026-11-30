package com.ilyalivingstone.aiadvent.day21.embed;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.io.DataOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;

import static org.junit.jupiter.api.Assertions.assertArrayEquals;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

class EmbeddingCacheTest {

    @TempDir
    Path temp;

    @Test
    void saveAndLoadRoundTrip() throws IOException {
        Path file = temp.resolve("cache.bin");
        EmbeddingCache cache = new EmbeddingCache(4);
        cache.put("aaaaaaaaaaaaaaaa", new float[]{1f, 2f, 3f, 4f});
        cache.put("bbbbbbbbbbbbbbbb", new float[]{0.5f, 0.5f, 0.5f, 0.5f});
        cache.save(file);

        EmbeddingCache loaded = EmbeddingCache.load(file, 4);
        assertEquals(2, loaded.size());
        assertArrayEquals(new float[]{1f, 2f, 3f, 4f}, loaded.get("aaaaaaaaaaaaaaaa"));
        assertTrue(loaded.has("bbbbbbbbbbbbbbbb"));
    }

    @Test
    void saveIsDeterministicRegardlessOfInsertionOrder() throws IOException {
        Path first = temp.resolve("first.bin");
        Path second = temp.resolve("second.bin");
        EmbeddingCache a = new EmbeddingCache(2);
        a.put("bbbbbbbbbbbbbbbb", new float[]{0.5f, 0.25f});
        a.put("aaaaaaaaaaaaaaaa", new float[]{1f, 2f});
        a.save(first);

        EmbeddingCache b = new EmbeddingCache(2);
        b.put("aaaaaaaaaaaaaaaa", new float[]{1f, 2f});
        b.put("bbbbbbbbbbbbbbbb", new float[]{0.5f, 0.25f});
        b.save(second);

        assertArrayEquals(Files.readAllBytes(first), Files.readAllBytes(second));
        assertEquals(com.ilyalivingstone.aiadvent.day21.io.Sha256.ofFile(first),
                com.ilyalivingstone.aiadvent.day21.io.Sha256.ofFile(second));
    }

    @Test
    void differentDimIsIgnored() throws IOException {
        Path file = temp.resolve("cache.bin");
        EmbeddingCache cache = new EmbeddingCache(4);
        cache.put("id", new float[]{1f, 2f, 3f, 4f});
        cache.save(file);
        assertEquals(0, EmbeddingCache.load(file, 8).size());
    }

    @Test
    void corruptFileIsIgnored() throws IOException {
        Path file = temp.resolve("broken.bin");
        Files.writeString(file, "not a cache", StandardCharsets.UTF_8);
        assertEquals(0, EmbeddingCache.load(file, 4).size());
    }

    @Test
    void missingFileGivesEmptyCache() {
        assertEquals(0, EmbeddingCache.load(temp.resolve("absent.bin"), 1024).size());
    }

    @Test
    void retainAllDropsStaleIds() {
        EmbeddingCache cache = new EmbeddingCache(2);
        cache.put("keep", new float[]{1f, 0f});
        cache.put("drop", new float[]{0f, 1f});
        cache.retainAll(List.of("keep"));
        assertEquals(1, cache.size());
        assertTrue(cache.has("keep"));
        assertFalse(cache.has("drop"));
    }

    @Test
    void wrongVectorDimRejected() {
        EmbeddingCache cache = new EmbeddingCache(3);
        assertThrows(IllegalArgumentException.class, () -> cache.put("x", new float[]{1f, 2f}));
    }

    @Test
    void nonFiniteVectorRejected() {
        EmbeddingCache cache = new EmbeddingCache(2);
        assertThrows(IllegalArgumentException.class, () -> cache.put("x", new float[]{Float.NaN, 1f}));
    }

    @Test
    void readerReportsHeaderAndVectors() throws Exception {
        Path file = temp.resolve("cache.bin");
        EmbeddingCache cache = new EmbeddingCache(2);
        cache.put("aaaaaaaaaaaaaaaa", new float[]{1f, 2f});
        cache.save(file);

        EmbeddingCacheReader.Report report = EmbeddingCacheReader.read(file, 2);
        assertEquals(EmbeddingCache.MAGIC, report.magic());
        assertEquals(1, report.version());
        assertEquals(2, report.dim());
        assertEquals(1, report.declaredCount());
        assertEquals(1, report.records());
        assertEquals(0, report.trailingBytes());
        assertEquals(1, report.uniqueKeys().size());
        assertEquals("aaaaaaaaaaaaaaaa", report.entries().getFirst().key());
    }

    @Test
    void readerRejectsWrongDim() throws IOException {
        Path file = temp.resolve("cache.bin");
        EmbeddingCache cache = new EmbeddingCache(2);
        cache.put("x", new float[]{1f, 2f});
        cache.save(file);
        assertThrows(EmbeddingCacheReader.CacheFormatException.class,
                () -> EmbeddingCacheReader.read(file, 3));
    }

    @Test
    void readerRejectsWrongMagic() throws IOException {
        Path file = temp.resolve("broken.bin");
        try (DataOutputStream out = new DataOutputStream(Files.newOutputStream(file))) {
            out.writeInt(0xDEADBEEF);
        }
        assertThrows(EmbeddingCacheReader.CacheFormatException.class,
                () -> EmbeddingCacheReader.read(file));
    }

    @Test
    void readerDetectsDuplicateKeysAndTrailingBytes() throws Exception {
        Path file = temp.resolve("dup.bin");
        try (DataOutputStream out = new DataOutputStream(Files.newOutputStream(file))) {
            out.writeInt(EmbeddingCache.MAGIC);
            out.writeInt(EmbeddingCache.VERSION);
            out.writeInt(2);
            out.writeInt(2);
            for (int i = 0; i < 2; i++) {
                byte[] id = "same".getBytes(StandardCharsets.UTF_8);
                out.writeByte(id.length);
                out.write(id);
                out.writeFloat(1f);
                out.writeFloat(0f);
            }
            out.writeByte(0x7F);
        }
        EmbeddingCacheReader.Report report = EmbeddingCacheReader.read(file, 2);
        assertEquals(2, report.records());
        assertEquals(List.of("same"), report.duplicateKeys());
        assertEquals(1, report.trailingBytes());
        assertNotNull(report.warnings().getFirst());
        assertNull(EmbeddingCache.load(file, 2).get("missing"));
    }
}
