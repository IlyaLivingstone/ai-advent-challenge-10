package com.ilyalivingstone.aiadvent.day22.retrieval;

/**
 * Ошибка retrieval с категорией, по которой CLI выбирает exit code.
 *
 * <p>Сообщения не содержат текста чанков и секретов: только пути, имена
 * полей, размерности и ids.</p>
 */
public final class RetrievalException extends Exception {

    private static final long serialVersionUID = 1L;

    /** Категория ошибки; определяет exit code CLI. */
    public enum Kind {
        /** Нет/битый каталог индекса или Lucene не открывается. */
        INDEX,
        /** Нет модели эмбеддингов или она не загружается. */
        MODEL,
        /** В индексе нет векторов либо размерность/модель не совпадают. */
        VECTORS,
        /** Нарушена целостность index-meta/chunks.jsonl/Lucene. */
        INTEGRITY,
        /** Некорректный/пустой запрос. */
        QUERY,
        /** Некорректная конфигурация retrieval. */
        CONFIG
    }

    private final Kind kind;

    public RetrievalException(Kind kind, String message) {
        super(message);
        this.kind = kind;
    }

    public RetrievalException(Kind kind, String message, Throwable cause) {
        super(message, cause);
        this.kind = kind;
    }

    public Kind kind() {
        return kind;
    }
}
