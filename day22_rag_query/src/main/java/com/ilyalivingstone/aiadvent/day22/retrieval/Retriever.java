package com.ilyalivingstone.aiadvent.day22.retrieval;

import java.util.List;

/**
 * Контракт retrieval для LLM-слоя и оценки.
 *
 * <p>Реализация обязана возвращать детерминированный порядок для одного и
 * того же запроса и статичного индекса, а также никогда не возвращать
 * {@code null} вместо списка.</p>
 */
public interface Retriever extends AutoCloseable {

    /**
     * Возвращает до {@code topK} чанков после RRF-слияния.
     *
     * @param query непустой запрос; пустой/пробельный — {@link RetrievalException} с kind=QUERY
     * @param topK  желаемое число чанков; при {@code topK <= 0} берётся значение из конфигурации
     * @return неизменяемый список хитов в детерминированном порядке (может быть пустым)
     * @throws RetrievalException битый индекс, нет векторов/модели, некорректный запрос
     */
    List<SearchHit> retrieve(String query, int topK) throws RetrievalException;

    /** Идентификатор индекса: {@code s1}, {@code s2} или basename каталога. */
    String indexId();

    @Override
    default void close() {
    }
}
