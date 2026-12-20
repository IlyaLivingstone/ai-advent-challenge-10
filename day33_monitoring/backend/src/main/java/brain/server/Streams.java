package brain.server;

import brain.ai.LlmTelemetry;
import brain.ai.LlmRejection;
import brain.api.ConversationEvent;
import brain.api.ConversationEventType;
import brain.api.EventType;
import brain.api.StreamEvent;
import brain.api.SynapseRagEvent;
import brain.api.SynapseSourceEvent;
import java.io.IOException;
import java.time.Duration;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.*;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.BooleanSupplier;
import java.util.function.Consumer;
import java.util.function.BiConsumer;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.http.MediaType;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.transaction.event.TransactionalEventListener;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;

@Component
class Streams {
    interface Chat { void run(Consumer<StreamEvent> emit, BooleanSupplier cancelled); }
    interface Conversation { void run(ConversationOutput emit, BooleanSupplier cancelled); }
    record ConversationOutput(Consumer<ConversationEvent> standard, Consumer<SynapseRagEvent> rag,
                              Consumer<SynapseSourceEvent> source) {}
    private interface Work { void run(SseEmitter emitter, BooleanSupplier cancelled); }
    private record Watch(UUID owner, SseEmitter emitter) {}
    private final Set<Watch> watchers = ConcurrentHashMap.newKeySet();
    private final ConcurrentMap<SseEmitter, Runnable> chats = new ConcurrentHashMap<>();
    private final Semaphore chatSlots = new Semaphore(32);
    private final ExecutorService executor;
    private final LlmGuard llm;

    Streams(@Qualifier("streamExecutor") ExecutorService executor, LlmGuard llm) {
        this.executor = executor;
        this.llm = llm;
    }

    SseEmitter watch(UUID owner) {
        var emitter = new SseEmitter(Duration.ofMinutes(25).toMillis());
        var watcher = new Watch(owner, emitter);
        watchers.add(watcher);
        emitter.onCompletion(() -> watchers.remove(watcher));
        emitter.onTimeout(() -> { watchers.remove(watcher); emitter.complete(); });
        emitter.onError(ex -> watchers.remove(watcher));
        heartbeat(emitter, () -> watchers.remove(watcher));
        return emitter;
    }

    @TransactionalEventListener
    public void changed(NoteStore.Updated change) {
        if (watchers.isEmpty()) return;
        // Commit has already happened; a slow client must not hold up the mutation response.
        try {
            executor.execute(() -> {
                for (var watcher : watchers) if (watcher.owner.equals(change.owner())) {
                    try { send(watcher.emitter, new StreamEvent(EventType.change, null, null, change.cursor())); }
                    catch (RuntimeException ex) { watchers.remove(watcher); }
                }
            });
        } catch (RejectedExecutionException ignored) { /* process shutting down */ }
    }

    SseEmitter chat(Chat action) {
        return start((emitter, done) -> {
            action.run(event -> {
                if (done.getAsBoolean()) throw new CancellationException();
                if (event.type() == EventType.delta || event.type() == EventType.source) send(emitter, event);
            }, done);
            if (!done.getAsBoolean()) send(emitter, terminal(EventType.done, null));
        }, (emitter, error) -> send(emitter, error == null ? terminal(EventType.error, "Не удалось получить ответ")
                : new StreamEvent(EventType.error, error.getMessage(), null, null, error.reason().name(), error.retryAfterSeconds())));
    }

    SseEmitter conversation(Conversation action, Runnable settled, boolean trace) {
        return start((emitter, done) -> {
            BiConsumer<String, Object> send = (name, event) -> {
                if (done.getAsBoolean()) throw new CancellationException();
                send(emitter, name, event);
            };
            action.run(new ConversationOutput(event -> send.accept(event.type().name(), event),
                    trace ? event -> send.accept(event.type().name(), event) : null,
                    trace ? event -> send.accept(event.type().name(), event) : null), done);
        }, (emitter, error) -> {
            var event = error == null ? new ConversationEvent(ConversationEventType.error, "Не удалось завершить ответ.", null, null, null)
                    : new ConversationEvent(ConversationEventType.error, error.getMessage(), null, null, null,
                            error.reason().name(), error.retryAfterSeconds());
            send(emitter, event.type().name(), event);
        }, settled);
    }

    private SseEmitter start(Work work, BiConsumer<SseEmitter, LlmRejection> error) {
        return start(work, error, () -> {});
    }

    private SseEmitter start(Work work, BiConsumer<SseEmitter, LlmRejection> error, Runnable settled) {
        if (!chatSlots.tryAcquire()) throw llm.busy();
        var emitter = new SseEmitter(Duration.ofMinutes(3).toMillis());
        var cancelled = new AtomicBoolean();
        var running = new AtomicReference<Thread>();
        Runnable stop = () -> {
            cancelled.set(true);
            chats.remove(emitter);
            var thread = running.get();
            if (thread != null && thread != Thread.currentThread()) thread.interrupt();
        };
        emitter.onCompletion(stop);
        emitter.onError(ex -> stop.run());
        emitter.onTimeout(() -> { stop.run(); emitter.complete(); });
        chats.put(emitter, stop);
        try {
            executor.execute(() -> {
                running.set(Thread.currentThread());
                BooleanSupplier done = () -> cancelled.get() || Thread.currentThread().isInterrupted();
                try {
                    if (done.getAsBoolean()) return;
                    heartbeat(emitter, stop);
                    if (done.getAsBoolean()) return;
                    LlmTelemetry.inNewTurn(() -> { work.run(emitter, done); return null; });
                } catch (CancellationException ignored) {
                    // Request closed.
                } catch (RuntimeException ex) {
                    if (!done.getAsBoolean()) {
                        try {
                            var rejection = ex instanceof LlmRejection typed ? typed : null;
                            error.accept(emitter, rejection);
                            if (rejection != null) llm.reported(rejection, LlmGuard.Channel.sse);
                        }
                        catch (CancellationException ignored) { /* request closed */ }
                    }
                } finally {
                    running.set(null);
                    stop.run();
                    chatSlots.release();
                    settled.run();
                    emitter.complete();
                }
            });
        } catch (RejectedExecutionException ex) {
            stop.run();
            chatSlots.release();
            throw llm.busy();
        }
        return emitter;
    }

    @Scheduled(fixedDelay = 2500)
    void keepAlive() {
        chats.forEach(Streams::heartbeat);
        for (var watcher : watchers) heartbeat(watcher.emitter, () -> watchers.remove(watcher));
    }

    private static StreamEvent terminal(EventType type, String text) { return new StreamEvent(type, text, null, null); }

    private static void send(SseEmitter emitter, StreamEvent event) {
        send(emitter, event.type().name(), event);
    }

    private static void send(SseEmitter emitter, String name, Object event) {
        try { emitter.send(SseEmitter.event().name(name).data(event, MediaType.APPLICATION_JSON)); }
        catch (IOException | IllegalStateException ex) {
            emitter.completeWithError(ex);
            throw new CancellationException();
        }
    }

    private static void heartbeat(SseEmitter emitter, Runnable onDisconnect) {
        try { emitter.send(SseEmitter.event().comment("keep-alive")); }
        catch (IOException | IllegalStateException ex) {
            onDisconnect.run();
            emitter.completeWithError(ex);
        }
    }
}
