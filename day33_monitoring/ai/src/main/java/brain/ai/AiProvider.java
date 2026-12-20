package brain.ai;

import java.util.List;
import java.util.function.BooleanSupplier;

interface AiProvider {
    record AnswerVariant(String model, String promptVersion) {}

    boolean available();
    default void checkAvailability() {}
    String enrich(String note);
    String answer(String question, List<KnowledgeStore.Passage> passages, BooleanSupplier cancelled);
    default AnswerVariant answerVariant(String question, int sources) {
        return new AnswerVariant(getClass().getName(), "v1");
    }
    default void answerCacheEvent(boolean hit) {}
}
