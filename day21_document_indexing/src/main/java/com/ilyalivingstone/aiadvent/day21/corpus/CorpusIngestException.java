package com.ilyalivingstone.aiadvent.day21.corpus;

/** Ошибка ingest/валидации артефактов (CLI: exit 4). */
public class CorpusIngestException extends RuntimeException {

    private static final long serialVersionUID = 1L;

    public CorpusIngestException(String message) {
        super(message);
    }

    public CorpusIngestException(String message, Throwable cause) {
        super(message, cause);
    }
}
