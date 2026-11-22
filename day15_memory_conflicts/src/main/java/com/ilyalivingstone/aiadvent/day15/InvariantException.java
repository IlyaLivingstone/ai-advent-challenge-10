package com.ilyalivingstone.aiadvent.day15;

/**
 * Ошибка явной команды изменения инвариантов. Бросается до изменения хранилища,
 * поэтому при ошибке инварианты и журнал остаются нетронутыми.
 */
public class InvariantException extends RuntimeException {

    private final String code;
    private final String invariantId;
    private final Integer expectedVersion;
    private final Integer actualVersion;
    private final int statusCode;

    private InvariantException(String code, String invariantId, Integer expectedVersion,
                               Integer actualVersion, String message, int statusCode) {
        super(message);
        this.code = code;
        this.invariantId = invariantId;
        this.expectedVersion = expectedVersion;
        this.actualVersion = actualVersion;
        this.statusCode = statusCode;
    }

    public static InvariantException badRequest(String code, String invariantId, String message) {
        return new InvariantException(code, invariantId, null, null, message, 400);
    }

    public static InvariantException notFound(String invariantId) {
        return new InvariantException("invariant-not-found", invariantId, null, null,
                "Инвариант «" + invariantId + "» не найден. Список доступен в GET /api/agent/invariants.",
                404);
    }

    public static InvariantException versionConflict(String invariantId, int expectedVersion, int actualVersion) {
        return new InvariantException("version-conflict", invariantId, expectedVersion, actualVersion,
                "Конфликт версий инварианта «" + invariantId + "»: ожидалась версия " + expectedVersion
                        + ", актуальная версия " + actualVersion + ". Инвариант не изменён; "
                        + "перечитайте список и повторите явную команду.",
                409);
    }

    public static InvariantException noChanges(String invariantId) {
        return new InvariantException("no-changes", invariantId, null, null,
                "Изменений нет: значение и активность инварианта «" + invariantId
                        + "» уже такие. Журнал не пополнялся.",
                400);
    }

    public String code() {
        return code;
    }

    public String invariantId() {
        return invariantId;
    }

    public Integer expectedVersion() {
        return expectedVersion;
    }

    public Integer actualVersion() {
        return actualVersion;
    }

    public int statusCode() {
        return statusCode;
    }
}
