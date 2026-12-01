package com.ilyalivingstone.aiadvent.day22.index;

import java.util.List;
import java.util.Map;

/**
 * Имена полей Lucene-индекса дня 21.
 *
 * <p>Перенесено из {@code sufler-rc-robot}
 * ({@code ru.a3lab.sufler.search.index.Fields}) и адаптировано под generic
 * модель чанка: обязательные метаданные
 * {@code source/title/file/section/chunk_id/strategy/offsets/synthetic}
 * пишутся <b>stored-полями</b>, а не остаются только в JSONL.</p>
 */
public final class Fields {

    private Fields() {
    }

    // --- индексируемые текстовые поля (BM25) --------------------------------
    public static final String TEXT = "text";
    public static final String TEXT_RU = "text_ru";
    public static final String TITLE = "title";
    public static final String SYMBOL = "symbol";
    public static final String FQN = "fqn";
    public static final String PATH = "path";
    public static final String SECTION = "section";

    /** Вектор bge-m3 (HNSW-граф строит Lucene). */
    public static final String VECTOR = "vector";

    // --- stored-поля (префикс s_, чтобы не смешивать с индексируемыми) -----
    public static final String S_CHUNK_ID = "s_chunk_id";
    public static final String S_SOURCE = "s_source";
    public static final String S_TITLE = "s_title";
    public static final String S_FILE = "s_file";
    public static final String S_SECTION = "s_section";
    public static final String S_STRATEGY = "s_strategy";
    public static final String S_START_CHAR = "s_start_char";
    public static final String S_END_CHAR = "s_end_char";
    public static final String S_SYNTHETIC = "s_synthetic";
    public static final String S_SYNTHETIC_REASON = "s_synthetic_reason";
    public static final String S_EXACT_SLICE = "s_exact_slice";
    public static final String S_START_LINE = "s_start_line";
    public static final String S_END_LINE = "s_end_line";
    public static final String S_TYPE = "s_type";
    public static final String S_SYMBOL_KIND = "s_symbol_kind";
    public static final String S_SYMBOL = "s_symbol";
    public static final String S_FQN = "s_fqn";
    public static final String S_NOTE = "s_note";
    public static final String S_TEXT = "s_text";
    public static final String S_CHARS = "s_chars";

    /**
     * Метаданные, без которых чанк не считается корректно проиндексированным.
     *
     * <p>{@code s_start_char}/{@code s_end_char} сюда не входят: они обязательны
     * только для {@code synthetic=false}. Условие «synthetic XOR offsets»
     * проверяется отдельно в {@link IndexVerifier}.</p>
     */
    public static final List<String> MANDATORY_STORED = List.of(
            S_CHUNK_ID, S_SOURCE, S_TITLE, S_FILE, S_SECTION, S_STRATEGY,
            S_SYNTHETIC, S_TYPE, S_START_LINE, S_END_LINE, S_TEXT);

    /** Поля, по которым идёт BM25-поиск. */
    public static final String[] QUERY_FIELDS = {TITLE, SYMBOL, FQN, PATH, SECTION, TEXT, TEXT_RU};

    /** Веса полей: символ важнее текста, путь и секция — вспомогательные. */
    public static final Map<String, Float> QUERY_BOOSTS = Map.of(
            TITLE, 4.0f,
            SYMBOL, 6.0f,
            FQN, 3.0f,
            PATH, 1.5f,
            SECTION, 2.0f,
            TEXT, 1.0f,
            TEXT_RU, 0.9f);
}
