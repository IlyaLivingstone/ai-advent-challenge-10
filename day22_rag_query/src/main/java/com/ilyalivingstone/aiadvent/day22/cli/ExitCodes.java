package com.ilyalivingstone.aiadvent.day22.cli;

import com.ilyalivingstone.aiadvent.day22.retrieval.RetrievalException;

/**
 * Exit codes Day 22 (см. docs/ARCHITECTURE.md §6).
 *
 * <ul>
 *   <li>0 — успех;</li>
 *   <li>2 — ошибка аргументов/конфигурации или пустой запрос;</li>
 *   <li>3 — нет индекса, модели, векторов или ключа;</li>
 *   <li>4 — LLM/HTTP после retries;</li>
 *   <li>5 — битые данные/JSONL/метаданные/целостность индекса.</li>
 * </ul>
 */
public final class ExitCodes {

    public static final int SUCCESS = 0;
    public static final int INTERNAL = 1;
    public static final int ARGUMENTS = 2;
    public static final int MISSING_INPUT = 3;
    public static final int LLM = 4;
    public static final int DATA = 5;

    private ExitCodes() {
    }

    /** Отображает категорию retrieval-ошибки в exit code. */
    public static int of(RetrievalException.Kind kind) {
        return switch (kind) {
            case INDEX, MODEL, VECTORS -> MISSING_INPUT;
            case INTEGRITY -> DATA;
            case QUERY, CONFIG -> ARGUMENTS;
        };
    }
}
