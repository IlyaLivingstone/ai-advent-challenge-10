package com.ilyalivingstone.aiadvent.day18;

/**
 * Ошибка явных операций с памятью. Бросается до изменения хранилища:
 * при ошибке и активные факты, и журнал остаются нетронутыми.
 */
public class MemoryException extends RuntimeException {

    private final String code;
    private final int statusCode;

    private MemoryException(String code, String message, int statusCode) {
        super(message);
        this.code = code;
        this.statusCode = statusCode;
    }

    public static MemoryException badRequest(String code, String message) {
        return new MemoryException(code, message, 400);
    }

    public static MemoryException notFound(String key) {
        return new MemoryException("fact-not-found",
                "Активный факт памяти «" + key + "» не найден. Список доступен в GET /api/agent/memory/facts.",
                404);
    }

    public static MemoryException staleTimestamp(String key, Object incoming, Object actual) {
        return new MemoryException("stale-timestamp",
                "Устаревшая запись памяти «" + key + "» не может перезаписать более новую: "
                        + "timestamp " + incoming + " не позже актуального " + actual
                        + ". Значение памяти не изменено.",
                409);
    }

    public String code() {
        return code;
    }

    public int statusCode() {
        return statusCode;
    }
}
