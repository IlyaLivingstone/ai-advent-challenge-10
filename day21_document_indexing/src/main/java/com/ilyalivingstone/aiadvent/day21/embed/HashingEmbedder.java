package com.ilyalivingstone.aiadvent.day21.embed;

import java.util.Locale;

/**
 * Детерминированный feature-hashing эмбеддер для JUnit и среды без модели.
 *
 * <p>Он <b>не семантический</b>: совпадают только слова. В метаданных индекса
 * такой режим явно помечается ({@code embedder=hash-<dim>}), а приёмочный
 * прогон выполняется на bge-m3.</p>
 */
public final class HashingEmbedder implements Embedder {

    private final int dim;

    public HashingEmbedder() {
        this(256);
    }

    public HashingEmbedder(int dim) {
        if (dim <= 0) {
            throw new IllegalArgumentException("dim должен быть > 0");
        }
        this.dim = dim;
    }

    @Override
    public String name() {
        return "hash-" + dim;
    }

    @Override
    public int dim() {
        return dim;
    }

    @Override
    public float[] embed(String text) {
        float[] vector = new float[dim];
        for (String token : text.toLowerCase(Locale.ROOT).split("[^\\p{L}\\p{N}]+")) {
            if (token.isEmpty()) {
                continue;
            }
            int hash = murmur(token);
            int index = Math.floorMod(hash, dim);
            vector[index] += (hash & 1) == 0 ? 1f : -1f;
        }
        return Vectors.l2(vector);
    }

    private static int murmur(String token) {
        int h = 0x9747b28c;
        for (int i = 0; i < token.length(); i++) {
            h ^= token.charAt(i);
            h *= 0x5bd1e995;
            h ^= h >>> 13;
        }
        h ^= h >>> 15;
        h *= 0x27d4eb2d;
        h ^= h >>> 15;
        return h;
    }
}
