package com.ilyalivingstone.aiadvent.day21.io;

/**
 * Минимальный JSON-эскейпер без внешних зависимостей.
 *
 * <p>Перенесено из внешнего проекта {@code sufler-rc-robot}
 * ({@code ru.a3lab.sufler.indexer.io.Json}).</p>
 */
public final class Json {

    private Json() {
    }

    public static String quote(String value) {
        if (value == null) {
            return "null";
        }
        StringBuilder sb = new StringBuilder(value.length() + 16);
        sb.append('"');
        for (int i = 0; i < value.length(); i++) {
            char c = value.charAt(i);
            switch (c) {
                case '"' -> sb.append("\\\"");
                case '\\' -> sb.append("\\\\");
                case '\n' -> sb.append("\\n");
                case '\r' -> sb.append("\\r");
                case '\t' -> sb.append("\\t");
                case '\b' -> sb.append("\\b");
                case '\f' -> sb.append("\\f");
                default -> {
                    if (c < 0x20) {
                        sb.append(String.format("\\u%04x", (int) c));
                    } else {
                        sb.append(c);
                    }
                }
            }
        }
        return sb.append('"').toString();
    }

    public static String number(long value) {
        return Long.toString(value);
    }

    public static String bool(boolean value) {
        return Boolean.toString(value);
    }
}
