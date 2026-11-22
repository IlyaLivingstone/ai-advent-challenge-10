package com.ilyalivingstone.aiadvent.day15;

import java.time.Instant;
import java.util.List;

/**
 * Результат кодовой проверки ответа до выдачи пользователю.
 *
 * <p>{@code answer} — исходный ответ модели (аудит). {@code safeAnswer} — то, что
 * действительно можно показать: при нарушении это отказ с указанием инварианта,
 * а не нарушающий текст.</p>
 */
public record GuardResult(
        boolean passed,
        Instant checkedAt,
        List<GuardViolation> violations,
        String answer,
        String safeAnswer
) {
    public GuardResult {
        violations = violations == null ? List.of() : List.copyOf(violations);
        checkedAt = checkedAt == null ? Instant.now() : checkedAt;
        answer = answer == null ? "" : answer;
        safeAnswer = safeAnswer == null ? answer : safeAnswer;
    }

    public List<String> invariantIds() {
        return violations.stream().map(GuardViolation::invariantId).distinct().toList();
    }
}
