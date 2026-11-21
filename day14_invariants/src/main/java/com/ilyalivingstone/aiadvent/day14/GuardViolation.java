package com.ilyalivingstone.aiadvent.day14;

/**
 * Нарушение активного инварианта, найденное детерминированными правилами guard-а.
 * {@code matched} — фрагмент, который сработал (может содержать запрещённую формулировку),
 * поэтому он не попадает в безопасный ответ пользователю, а остаётся только в аудите проверок.
 */
public record GuardViolation(
        String invariantId,
        String invariantTitle,
        InvariantType type,
        String matched,
        String reason
) {
}
