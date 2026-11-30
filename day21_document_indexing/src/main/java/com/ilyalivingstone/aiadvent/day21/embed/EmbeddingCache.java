package com.ilyalivingstone.aiadvent.day21.embed;

import java.io.BufferedInputStream;
import java.io.BufferedOutputStream;
import java.io.DataInputStream;
import java.io.DataOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.util.ArrayList;
import java.util.Collection;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * Кэш векторов «id → float[dim]» в бинарном формате {@code SUF1}.
 *
 * <p>Формат перенесён из {@code sufler-rc-robot}
 * ({@code ru.a3lab.sufler.search.embed.EmbeddingCache}) и совместим с ним:
 * big-endian {@code int32 magic=0x53554631}, {@code int32 version=1},
 * {@code int32 dim}, {@code int32 count}, далее {@code count} записей
 * «uint8 длина id, id UTF-8, float32 × dim».</p>
 *
 * <p>Запись отсортирована по ключу: один и тот же набор векторов даёт
 * побайтово одинаковый файл (важно для воспроизводимости индекса). Формат
 * кэша не меняется — сортировка лишь фиксирует порядок записей.</p>
 */
public final class EmbeddingCache {

    static final int MAGIC = 0x53554631; // "SUF1"
    static final int VERSION = 1;
    static final int MAX_COUNT = 10_000_000;

    private final int dim;
    private final Map<String, float[]> vectors;

    public EmbeddingCache(int dim) {
        this(dim, new HashMap<>());
    }

    private EmbeddingCache(int dim, Map<String, float[]> vectors) {
        if (dim <= 0) {
            throw new IllegalArgumentException("dim должен быть > 0");
        }
        this.dim = dim;
        this.vectors = vectors;
    }

    public int dim() {
        return dim;
    }

    public int size() {
        return vectors.size();
    }

    public Set<String> keys() {
        return Set.copyOf(vectors.keySet());
    }

    public boolean has(String id) {
        return vectors.containsKey(id);
    }

    public float[] get(String id) {
        return vectors.get(id);
    }

    public void put(String id, float[] vector) {
        if (vector.length != dim) {
            throw new IllegalArgumentException("вектор " + id + " размерности " + vector.length + " вместо " + dim);
        }
        if (!Vectors.finite(vector)) {
            throw new IllegalArgumentException("вектор " + id + " содержит NaN/Infinity");
        }
        vectors.put(id, vector);
    }

    /** Добавляет векторы из другого кэша той же размерности (свои записи важнее). */
    public void mergeFrom(EmbeddingCache other) {
        if (other.dim != dim) {
            throw new IllegalArgumentException("разная размерность кэшей: " + dim + " vs " + other.dim);
        }
        other.vectors.forEach(vectors::putIfAbsent);
    }

    /** Убирает записи, которых больше нет в индексе. */
    public void retainAll(Collection<String> ids) {
        Set<String> keep = Set.copyOf(ids);
        vectors.keySet().removeIf(id -> !keep.contains(id));
    }

    /**
     * Читает кэш; при отсутствии файла, чужой размерности или повреждении
     * возвращает пустой кэш (пересчёт дешевле падения). Диагностический разбор
     * строгого формата — {@link EmbeddingCacheReader}.
     */
    public static EmbeddingCache load(Path file, int dim) {
        if (!Files.isRegularFile(file)) {
            return new EmbeddingCache(dim);
        }
        try {
            EmbeddingCacheReader.Report report = EmbeddingCacheReader.read(file, dim);
            Map<String, float[]> map = new HashMap<>(Math.max(16, report.entries().size() * 2));
            for (EmbeddingCacheReader.Entry entry : report.entries()) {
                map.put(entry.key(), entry.vector());
            }
            return new EmbeddingCache(dim, map);
        } catch (IOException | EmbeddingCacheReader.CacheFormatException e) {
            return new EmbeddingCache(dim);
        }
    }

    /** Атомарная детерминированная запись: сортировка по ключу, временный файл, move. */
    public void save(Path file) throws IOException {
        Path parent = file.toAbsolutePath().getParent();
        if (parent != null) {
            Files.createDirectories(parent);
        }
        Path tmp = file.resolveSibling(file.getFileName() + ".tmp");
        List<String> keys = new ArrayList<>(vectors.keySet());
        keys.sort(String::compareTo);
        try (DataOutputStream out = new DataOutputStream(new BufferedOutputStream(Files.newOutputStream(tmp)))) {
            out.writeInt(MAGIC);
            out.writeInt(VERSION);
            out.writeInt(dim);
            out.writeInt(keys.size());
            byte[] idBuffer = new byte[255];
            for (String key : keys) {
                byte[] id = key.getBytes(StandardCharsets.UTF_8);
                if (id.length > 255) {
                    throw new IOException("слишком длинный id чанка: " + key);
                }
                System.arraycopy(id, 0, idBuffer, 0, id.length);
                out.writeByte(id.length);
                out.write(idBuffer, 0, id.length);
                for (float value : vectors.get(key)) {
                    out.writeFloat(value);
                }
            }
        }
        try {
            Files.move(tmp, file, StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE);
        } catch (java.nio.file.AtomicMoveNotSupportedException e) {
            Files.move(tmp, file, StandardCopyOption.REPLACE_EXISTING);
        }
    }
}
