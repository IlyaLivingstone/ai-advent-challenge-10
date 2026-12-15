package brain.server;

import brain.api.EventType;
import brain.api.StreamEvent;
import java.io.IOException;
import java.time.Duration;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.*;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.BooleanSupplier;
import java.util.function.Consumer;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.http.MediaType;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.transaction.event.TransactionalEventListener;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;

@Component
class Streams {
    interface Chat { void run(Consumer<StreamEvent> emit, BooleanSupplier cancelled); }
    private record Watch(UUID owner, SseEmitter emitter) {}
    private final Set<Watch> watchers = ConcurrentHashMap.newKeySet();
    private final ConcurrentMap<SseEmitter, Runnable> chats = new ConcurrentHashMap<>();
    private final Semaphore chatSlots = new Semaphore(32);
    private final ExecutorService executor;

    Streams(@Qualifier("streamExecutor") ExecutorService executor) { this.executor = executor; }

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
        if (!chatSlots.tryAcquire()) throw ApiFailure.unavailable();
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
        heartbeat(emitter, stop);
        try {
            executor.execute(() -> {
                running.set(Thread.currentThread());
                BooleanSupplier done = () -> cancelled.get() || Thread.currentThread().isInterrupted();
                try {
                    if (done.getAsBoolean()) return;
                    action.run(event -> {
                        if (done.getAsBoolean()) throw new CancellationException();
                        if (event.type() == EventType.delta || event.type() == EventType.source) send(emitter, event);
                    }, done);
                    if (!done.getAsBoolean()) send(emitter, terminal(EventType.done, null));
                } catch (CancellationException ignored) {
                    // Request closed.
                } catch (RuntimeException ex) {
                    if (!done.getAsBoolean()) {
                        try { send(emitter, terminal(EventType.error, "Не удалось получить ответ")); }
                        catch (CancellationException ignored) { /* request closed */ }
                    }
                } finally {
                    running.set(null);
                    stop.run();
                    emitter.complete();
                    chatSlots.release();
                }
            });
        } catch (RejectedExecutionException ex) {
            stop.run();
            chatSlots.release();
            throw ApiFailure.unavailable();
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
        try { emitter.send(SseEmitter.event().name(event.type().name()).data(event, MediaType.APPLICATION_JSON)); }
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
