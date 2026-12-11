package com.ilyalivingstone.aiadvent.day28.cli;

/** Ошибка CLI с явным кодом возврата (2 — аргументы/конфиг, 3 — нет входа, 5 — данные). */
public class CliException extends RuntimeException {

    private static final long serialVersionUID = 1L;

    private final int exitCode;

    public CliException(int exitCode, String message) {
        super(message);
        this.exitCode = exitCode;
    }

    public CliException(int exitCode, String message, Throwable cause) {
        super(message, cause);
        this.exitCode = exitCode;
    }

    public int exitCode() {
        return exitCode;
    }
}
