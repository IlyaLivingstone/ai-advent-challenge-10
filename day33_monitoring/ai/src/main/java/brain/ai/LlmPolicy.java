package brain.ai;

import java.util.regex.Pattern;

final class LlmPolicy {
    private static final Pattern SIMPLE_QUESTION = Pattern.compile(
            "(?iuU)(?:когда|где|кто|сколько|какой|какая|какое|when|where|who|how many|which) [\\p{L}\\p{N} -]+\\?");
    private static final Pattern MULTI_PART = Pattern.compile("(?iuU)\\b(?:и|или|либо|сравни|почему|and|or|compare|why)\\b");

    private LlmPolicy() {}

    static int maxTokens(LlmTelemetry.Operation operation) {
        return switch (operation) {
            case agent_intent -> 100;
            case agent_chat -> 2400;
            case rag_answer, note_enrich -> 2200;
        };
    }

    static boolean simpleAnswer(String question, int sources) {
        if (sources < 1 || sources > 2 || question.length() > 160) return false;
        var trimmed = question.strip();
        return SIMPLE_QUESTION.matcher(trimmed).matches() && !MULTI_PART.matcher(trimmed).find();
    }
}
