package com.ilyalivingstone.aiadvent.day17.crm;

/**
 * Ошибка вызова REST mock API со стороны MCP-инструмента: HTTP-статус,
 * код ошибки и фактический текст ответа API.
 */
public class CrmApiException extends RuntimeException {

    private final int status;
    private final String code;

    public CrmApiException(int status, String code, String message) {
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

    public boolean notFound() {
        return status == 404;
    }
}
