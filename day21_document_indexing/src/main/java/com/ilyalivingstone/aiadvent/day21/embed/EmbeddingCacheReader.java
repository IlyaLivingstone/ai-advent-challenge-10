package com.ilyalivingstone.aiadvent.day21.embed;

import com.ilyalivingstone.aiadvent.day21.io.Sha256;

import java.io.BufferedInputStream;
import java.io.DataInputStream;
import java.io.FilterInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;

/**
 * Строгий разбор бинарного кэша {@code SUF1} для diagnostics и verify.
 *
 * <p>В отличие от лояльного {@link EmbeddingCache#load}, здесь ошибки формата
 * не скрываются: экспорт и проверка индекса должны видеть реальные факты
 * (magic/version/dim/count, дубликаты ключей, хвостовые байты).</p>
 */
public final class EmbeddingCacheReader {

    private EmbeddingCacheReader() {
    }

    /** Одна запись кэша. */
    public record Entry(String key, float[] vector) {
    }

    /** Разобранный файл кэша и его диагностические факты. */
    public record Report(
            Path path,
            String sha256,
            long size,
            int magic,
            int version,
            int dim,
            int declaredCount,
            List<Entry> entries,
            List<String> duplicateKeys,
            int trailingBytes,
            List<String> warnings) {

        public int records() {
            return entries.size();
        }

        public Set<String> uniqueKeys() {
            Set<String> keys = new LinkedHashSet<>();
            for (Entry entry : entries) {
                keys.add(entry.key());
            }
            return keys;
        }
    }

    /** Формат кэша не соответствует контракту {@code SUF1}. */
    public static final class CacheFormatException extends Exception {
        private static final long serialVersionUID = 1L;

        public CacheFormatException(String message) {
            super(message);
        }
    }

    public static Report read(Path file) throws IOException, CacheFormatException {
        return read(file, -1);
    }

    /**
     * Читает кэш и проверяет ожидаемую размерность.
     *
     * @param expectedDim ожидаемая размерность; {@code <= 0} — не проверять
     */
    public static Report read(Path file, int expectedDim) throws IOException, CacheFormatException {
        if (!Files.isRegularFile(file)) {
            throw new CacheFormatException("нет файла кэша: " + file);
        }
        long size = Files.size(file);
        String sha256 = Sha256.ofFile(file);
        List<String> warnings = new ArrayList<>();
        CountingInputStream counter = new CountingInputStream(
                new BufferedInputStream(Files.newInputStream(file)));
        try (DataInputStream in = new DataInputStream(counter)) {
            int magic = in.readInt();
            if (magic != EmbeddingCache.MAGIC) {
                throw new CacheFormatException(String.format(
                        "неверный magic кэша %s: ожидался 0x%08X", file, EmbeddingCache.MAGIC));
            }
            int version = in.readInt();
            if (version != EmbeddingCache.VERSION) {
                throw new CacheFormatException("неподдерживаемая версия кэша " + version + " в " + file);
            }
            int dim = in.readInt();
            if (dim <= 0 || dim > 65_536) {
                throw new CacheFormatException("некорректная размерность кэша " + dim + " в " + file);
            }
            if (expectedDim > 0 && dim != expectedDim) {
                throw new CacheFormatException("размерность кэша " + dim + " не совпадает с ожидаемой "
                        + expectedDim + " (" + file + ")");
            }
            int count = in.readInt();
            if (count < 0 || count > EmbeddingCache.MAX_COUNT) {
                throw new CacheFormatException("некорректное число записей кэша " + count + " в " + file);
            }
            List<Entry> entries = new ArrayList<>(count);
            Set<String> seen = new LinkedHashSet<>();
            List<String> duplicateKeys = new ArrayList<>();
            for (int i = 0; i < count; i++) {
                int idLength;
                try {
                    idLength = in.readUnsignedByte();
                } catch (java.io.EOFException e) {
                    throw new CacheFormatException("кэш оборван на записи " + (i + 1) + " из " + count
                            + " (" + file + ")");
                }
                byte[] idBytes = new byte[idLength];
                in.readFully(idBytes);
                String key = new String(idBytes, StandardCharsets.UTF_8);
                float[] vector = new float[dim];
                for (int j = 0; j < dim; j++) {
                    vector[j] = in.readFloat();
                }
                if (!Vectors.finite(vector)) {
                    throw new CacheFormatException("вектор " + key + " содержит NaN/Infinity (" + file + ")");
                }
                entries.add(new Entry(key, vector));
                if (!seen.add(key)) {
                    duplicateKeys.add(key);
                }
            }
            long trailing = size - counter.count();
            int trailingBytes = trailing <= 0 ? 0 : (int) Math.min(Integer.MAX_VALUE, trailing);
            if (trailingBytes > 0) {
                warnings.add("в кэше " + trailingBytes + " хвостовых байт после " + count + " записей");
            }
            return new Report(file, sha256, size, magic, version, dim, count,
                    List.copyOf(entries), List.copyOf(duplicateKeys), trailingBytes, List.copyOf(warnings));
        }
    }

    /** Поток с подсчётом прочитанных байт: нужен для поиска хвоста кэша. */
    private static final class CountingInputStream extends FilterInputStream {

        private long count;

        private CountingInputStream(InputStream in) {
            super(in);
        }

        long count() {
            return count;
        }

        @Override
        public int read() throws IOException {
            int value = super.read();
            if (value >= 0) {
                count++;
            }
            return value;
        }

        @Override
        public int read(byte[] buffer, int offset, int length) throws IOException {
            int read = super.read(buffer, offset, length);
            if (read > 0) {
                count += read;
            }
            return read;
        }

        @Override
        public long skip(long n) throws IOException {
            long skipped = super.skip(n);
            count += skipped;
            return skipped;
        }
    }
}
