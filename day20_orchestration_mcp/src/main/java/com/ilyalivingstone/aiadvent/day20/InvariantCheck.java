package com.ilyalivingstone.aiadvent.day20;

import java.time.Instant;
import java.util.List;

/**
 * Аудит одной кодовой проверки ответа. Хранится отдельно от сообщений диалога,
 * чтобы можно было посчитать, сколько нарушающих ответов остановил guard.
 */
public record InvariantCheck(
        String checkId,
        Instant at,
        String sessionId,
        String phase,
        boolean passed,
        String answer,
        String deliveredAnswer,
        List<GuardViolation> violations
) {
    public InvariantCheck {
        phase = phase == null || phase.isBlank() ? "final" : phase.strip();
        answer = answer == null ? "" : answer;
        deliveredAnswer = deliveredAnswer == null ? "" : deliveredAnswer;
        violations = violations == null ? List.of() : List.copyOf(violations);
        at = at == null ? Instant.now() : at;
    }
}
