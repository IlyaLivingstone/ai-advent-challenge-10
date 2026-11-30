package com.ilyalivingstone.aiadvent.day21.io;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.HexFormat;

/**
 * Детерминированные идентификаторы чанков.
 *
 * <p>Перенесено из внешнего проекта {@code sufler-rc-robot}
 * ({@code ru.a3lab.sufler.indexer.io.Ids}). В generic-корпусе роль группы
 * играет имя единицы сканирования ({@code unit}), а не git-repo.</p>
 */
public final class Ids {

    private Ids() {
    }

    public static String chunkId(String unit, String path, String symbolKind, String symbol,
                                 int startLine, int endLine, String text) {
        String material = unit + '\u0000' + path + '\u0000' + symbolKind + '\u0000'
                + (symbol == null ? "" : symbol) + '\u0000' + startLine + '\u0000' + endLine
                + '\u0000' + sha1(text);
        return sha1(material).substring(0, 16);
    }

    public static String sha1(String value) {
        try {
            MessageDigest digest = MessageDigest.getInstance("SHA-1");
            return HexFormat.of().formatHex(digest.digest(value.getBytes(StandardCharsets.UTF_8)));
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException("SHA-1 недоступен", e);
        }
    }
}
