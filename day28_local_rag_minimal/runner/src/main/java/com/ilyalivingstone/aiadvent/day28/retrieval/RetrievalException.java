package com.ilyalivingstone.aiadvent.day28.retrieval;

/**
 * Ошибка retrieval с категорией, по которой CLI выбирает exit code, а
 * сервис — HTTP-статус.
 *
 * <p>Сообщения не содержат текста чанков и секретов: только пути, имена
 * полей, размерности и chunk id.</p>
 */
public final class RetrievalException extends Exception {

    private static final long serialVersionUID = 1L;

    /** Категория ошибки. */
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
        CONFIG,
        /** Индекс собран не с COSINE/l2: threshold и similarity неприменимы. */
        SIMILARITY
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
