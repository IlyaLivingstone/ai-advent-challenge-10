package brain.ai;

import java.util.List;
import java.util.function.BooleanSupplier;

interface AiProvider {
    boolean available();
    String enrich(String note);
    String answer(String question, List<KnowledgeStore.Passage> passages, BooleanSupplier cancelled);
}
