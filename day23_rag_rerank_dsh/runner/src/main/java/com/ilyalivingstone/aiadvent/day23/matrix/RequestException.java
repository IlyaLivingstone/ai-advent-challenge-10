package com.ilyalivingstone.aiadvent.day23.matrix;

/**
 * Ошибка разбора API-запроса / несовместимого индекса: HTTP-статус + машинный
 * код из контракта (9.2). Текст не содержит приватных данных.
 */
public final class RequestException extends Exception {

    private static final long serialVersionUID = 1L;

    private final int status;
    private final String code;

    public RequestException(int status, String code, String message) {
        super(message);
        this.status = status;
        this.code = code;
    }

    public int status() {
        return status;
    }

    public String code() {
        return code;
    }
}
