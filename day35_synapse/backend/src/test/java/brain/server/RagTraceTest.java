package brain.server;

import brain.api.ChunkRef;
import brain.api.SynapseRagEvent;
import brain.api.SynapseRagStage;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CancellationException;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.stream.IntStream;
import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.*;

class RagTraceTest {
    @Test void actualContextIsDistinctAndIsNotReplayedOnAnotherGeneratorRound() {
        var events = new ArrayList<SynapseRagEvent>();
        var trace = new RagTrace(events::add, refs -> true, () -> {});
        var first = new ChunkRef(UUID.randomUUID(), 3L, 7);
        var second = new ChunkRef(first.noteId(), 3L, 8);
        trace.retrieve(List.of(first, second));
        trace.selected(List.of(second));
        assertEquals(1, events.size());
        assertEquals(List.of(first, second), events.getFirst().chunks());
        trace.contextDispatched();
        trace.contextDispatched();
        assertEquals(2, events.size());
        assertEquals(SynapseRagStage.context, events.getLast().stage());
        assertEquals(List.of(second), events.getLast().chunks());
    }

    @Test void cancellationAndStaleVersionsSuppressEventsAndEmptyStagesEmitNothing() {
        var events = new ArrayList<SynapseRagEvent>();
        var current = new AtomicBoolean(true);
        var cancelled = new AtomicBoolean(false);
        var trace = new RagTrace(events::add, refs -> current.get(), () -> {
            if (cancelled.get()) throw new CancellationException();
        });
        var refs = List.of(new ChunkRef(UUID.randomUUID(), 1L, 0));
        trace.retrieve(List.of());
        trace.selected(List.of());
        trace.contextDispatched();
        assertTrue(events.isEmpty());
        trace.selected(refs);
        current.set(false);
        trace.retrieve(refs);
        trace.contextDispatched();
        assertTrue(events.isEmpty());
        current.set(true);
        trace.selected(refs);
        cancelled.set(true);
        assertThrows(CancellationException.class, trace::contextDispatched);
        assertTrue(events.isEmpty());
    }

    @Test void stageAndPerEventBudgetsAreIndependent() {
        var events = new ArrayList<SynapseRagEvent>();
        var trace = new RagTrace(events::add, refs -> true, () -> {});
        var refs = IntStream.range(0, 8).mapToObj(i -> new ChunkRef(UUID.randomUUID(), 1L, i)).toList();
        for (int i = 0; i < 6; i++) {
            trace.retrieve(refs);
            trace.selected(refs);
        }
        trace.contextDispatched();
        assertEquals(8, events.size());
        for (var stage : SynapseRagStage.values()) {
            assertEquals(24, events.stream().filter(e -> e.stage() == stage).mapToInt(e -> e.chunks().size()).sum());
        }
        assertTrue(events.stream().allMatch(e -> e.chunks().equals(refs.subList(0, 6))));
    }
}
