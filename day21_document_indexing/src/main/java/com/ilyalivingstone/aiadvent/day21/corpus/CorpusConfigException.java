package com.ilyalivingstone.aiadvent.day21.corpus;

/** Ошибка конфигурации корпуса (CLI: exit 2). */
public class CorpusConfigException extends RuntimeException {

    private static final long serialVersionUID = 1L;

    public CorpusConfigException(String message) {
        super(message);
    }

    public CorpusConfigException(String message, Throwable cause) {
        super(message, cause);
    }
}
