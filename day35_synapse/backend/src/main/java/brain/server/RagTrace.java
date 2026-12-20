package brain.server;

import brain.api.ChunkRef;
import brain.api.SynapseRagEvent;
import brain.api.SynapseRagStage;
import brain.api.SynapseRagType;
import java.util.ArrayList;
import java.util.List;
import java.util.function.Consumer;
import java.util.function.Predicate;

/** Ephemeral, per-turn references only. Never serialized as a part of conversation history. */
final class RagTrace {
    private static final int EVENT_LIMIT = 6, STAGE_LIMIT = 24;
    private final Consumer<SynapseRagEvent> emit;
    private final Predicate<List<ChunkRef>> current;
    private final Runnable checkCancelled;
    private final List<List<ChunkRef>> awaitingGenerator = new ArrayList<>();
    private int retrieved, contextual;

    RagTrace(Consumer<SynapseRagEvent> emit, Predicate<List<ChunkRef>> current, Runnable checkCancelled) {
        this.emit = emit;
        this.current = current;
        this.checkCancelled = checkCancelled;
    }

    void retrieve(List<ChunkRef> refs) {
        retrieved += publish(SynapseRagStage.retrieve, refs, STAGE_LIMIT - retrieved);
    }

    void selected(List<ChunkRef> refs) {
        if (!refs.isEmpty() && contextual < STAGE_LIMIT) awaitingGenerator.add(List.copyOf(refs));
    }

    List<ChunkRef> contextDispatched() {
        var published = new ArrayList<ChunkRef>();
        for (var refs : awaitingGenerator) {
            int count = publish(SynapseRagStage.context, refs, STAGE_LIMIT - contextual);
            contextual += count;
            published.addAll(refs.subList(0, count));
        }
        awaitingGenerator.clear();
        return published;
    }

    private int publish(SynapseRagStage stage, List<ChunkRef> refs, int remaining) {
        int count = Math.min(refs.size(), Math.min(EVENT_LIMIT, remaining));
        if (count == 0) return 0;
        checkCancelled.run();
        var batch = List.copyOf(refs.subList(0, count));
        if (!current.test(batch)) return 0;
        checkCancelled.run();
        emit.accept(new SynapseRagEvent(SynapseRagType.rag, stage, batch));
        return count;
    }
}
