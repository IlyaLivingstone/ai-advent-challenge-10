package brain.ai;

import brain.api.Citation;
import brain.api.Filters;
import java.time.Duration;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.function.BooleanSupplier;
import java.util.function.Consumer;
import java.util.function.Function;
import java.util.function.LongSupplier;

/** Local, bounded cache for verified RAG citations, never for turns, SSE, tools or writes. */
final class RagCache {
    private static final Duration WAIT = Duration.ofSeconds(26); // provider RAG window is 25 s
    private static final long POLL_NANOS = Duration.ofMillis(50).toNanos();
    private final LinkedHashMap<Key, Entry> values = new LinkedHashMap<>(16, 0.75f, true);
    private final Map<Key, Flight> flights = new LinkedHashMap<>();
    private final LongSupplier clock;
    private final long ttlNanos;
    private final int entries;
    private final int flightLimit;

    RagCache() { this(Duration.ofSeconds(60), 256, 32, System::nanoTime); }

    RagCache(Duration ttl, int entries, int flightLimit, LongSupplier clock) {
        if (ttl.isZero() || ttl.isNegative() || entries < 1 || flightLimit < 1)
            throw new IllegalArgumentException("Invalid RAG cache limits");
        this.ttlNanos = ttl.toNanos();
        this.entries = entries;
        this.flightLimit = flightLimit;
        this.clock = clock;
    }

    record Source(UUID id, long version, String title, String text) {
        Source(KnowledgeStore.Passage passage) { this(passage.id(), passage.version(), passage.title(), passage.text()); }
    }

    // Permission semantics: owner-only, non-private, non-deleted. Every caller first retrieves and locks
    // current authorized sources. RAG does not consume thread history; each caller saves its own turn.
    record Key(UUID owner, Filters filters, String question, AiProvider.AnswerVariant variant, List<Source> sources) {
        Key {
            if (filters != null) filters = new Filters(filters.tags() == null ? null : List.copyOf(filters.tags()),
                    filters.category(), filters.favorite(), filters.archived(), filters.from(), filters.to());
            sources = List.copyOf(sources);
        }
    }

    List<Citation> read(Key key, BooleanSupplier cancelled, Consumer<Boolean> metric,
                        Function<BooleanSupplier, List<Citation>> load) {
        if (stopped(cancelled)) return List.of();
        Entry entry;
        Flight flight = null;
        boolean leader = false;
        synchronized (this) {
            long now = clock.getAsLong();
            values.values().removeIf(value -> now - value.storedAt >= ttlNanos);
            entry = values.get(key);
            if (entry == null) {
                flight = flights.get(key);
                if (flight != null) {
                    if (flight.abandoned) flight = null; // previous provider call is aborting
                    else flight.followers++;
                } else if (flights.size() < flightLimit) {
                    flight = new Flight();
                    flights.put(key, flight);
                    leader = true;
                }
            }
        }
        try { metric.accept(entry != null); }
        catch (RuntimeException ignored) { /* observability is fail-open */ }
        if (entry != null) return stopped(cancelled) ? List.of() : entry.citations;
        // The global provider admission still bounds bypass traffic; no unbounded flight-key queue.
        if (flight == null) return stopped(cancelled) ? List.of() : List.copyOf(load.apply(cancelled));
        if (!leader) return await(flight, cancelled);

        final Flight own = flight;
        BooleanSupplier abandon = () -> {
            boolean localStop = stopped(cancelled);
            synchronized (this) {
                if (Thread.currentThread().isInterrupted() || localStop && own.followers == 0) own.abandoned = true;
                return own.abandoned;
            }
        };
        try {
            var result = abandon.getAsBoolean() ? List.<Citation>of() : List.copyOf(load.apply(abandon));
            if (abandon.getAsBoolean()) result = List.of();
            synchronized (this) {
                if (!result.isEmpty()) {
                    values.put(key, new Entry(clock.getAsLong(), result));
                    if (values.size() > entries) values.pollFirstEntry();
                }
                if (own.abandoned && own.followers > 0) {
                    // A request thread may be forcibly interrupted by its SSE lifecycle; other callers
                    // get a terminal availability failure, not a misleading "no evidence" reply.
                    own.result.completeExceptionally(new LlmRejection(LlmRejection.Reason.llm_unavailable, null));
                } else own.result.complete(result);
                flights.remove(key);
            }
            return stopped(cancelled) ? List.of() : result;
        } catch (RuntimeException | Error failure) {
            synchronized (this) {
                own.result.completeExceptionally(failure);
                flights.remove(key);
            }
            throw failure;
        }
    }

    private List<Citation> await(Flight flight, BooleanSupplier cancelled) {
        long deadline = System.nanoTime() + WAIT.toNanos();
        try {
            while (!stopped(cancelled)) {
                long remaining = deadline - System.nanoTime();
                if (remaining <= 0) throw new LlmRejection(LlmRejection.Reason.llm_timeout, null);
                try {
                    var result = flight.result.get(Math.min(remaining, POLL_NANOS), TimeUnit.NANOSECONDS);
                    return stopped(cancelled) ? List.of() : result;
                } catch (TimeoutException interval) { /* check caller cancellation without cancelling shared work */ }
            }
            return List.of();
        } catch (InterruptedException stopped) {
            Thread.currentThread().interrupt();
            return List.of();
        } catch (ExecutionException failed) {
            if (stopped(cancelled)) return List.of();
            if (failed.getCause() instanceof RuntimeException runtime) throw runtime;
            if (failed.getCause() instanceof Error error) throw error;
            throw new AiFailure("Не удалось получить ответ ИИ");
        } finally {
            synchronized (this) { flight.followers--; }
        }
    }

    synchronized void invalidate(UUID owner, UUID id) {
        values.keySet().removeIf(key -> key.owner.equals(owner) && key.sources.stream().anyMatch(source -> source.id.equals(id)));
    }

    private static boolean stopped(BooleanSupplier cancelled) {
        return Thread.currentThread().isInterrupted() || cancelled.getAsBoolean();
    }

    private record Entry(long storedAt, List<Citation> citations) {}
    private static final class Flight {
        final CompletableFuture<List<Citation>> result = new CompletableFuture<>();
        int followers;
        boolean abandoned;
    }
}
