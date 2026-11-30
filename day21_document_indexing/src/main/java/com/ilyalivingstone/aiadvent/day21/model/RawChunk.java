package com.ilyalivingstone.aiadvent.day21.model;

/**
 * Промежуточный чанк до привязки к файлу и метаданным: строки, текст, символ.
 *
 * <p>Перенесено из внешнего проекта {@code sufler-rc-robot}
 * ({@code ru.a3lab.sufler.indexer.model.RawChunk}); поля не менялись.</p>
 */
public record RawChunk(
        int startLine,
        int endLine,
        String symbolKind,
        String symbol,
        String fqn,
        String title,
        String note,
        String text) {
}
