package com.ilyalivingstone.aiadvent.day23.io;

import java.nio.charset.StandardCharsets;

/** Короткие хэши для run state: сырые запросы и переформулировки не хранятся. */
public final class Hashes {

    public static final int QUERY_HASH_HEX_LENGTH = 12;

    private Hashes() {
    }

    /** SHA-256(request UTF-8), первые 12 hex — как в контракте Day 23. */
    public static String queryHash(String query) {
        String hex = Sha256.ofBytes(query.getBytes(StandardCharsets.UTF_8));
        return hex.substring(0, QUERY_HASH_HEX_LENGTH);
    }
}
