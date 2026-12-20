package brain.ai;

import static org.assertj.core.api.Assertions.*;

import brain.api.Citation;
import brain.api.Filters;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicLong;
import org.junit.jupiter.api.Test;

class RagCacheTest {
    private final UUID owner = UUID.randomUUID();
    private final RagCache.Source source = new RagCache.Source(UUID.randomUUID(), 1, "Стенд", "Встреча в среду.");
    private final RagCache.Source otherSource = new RagCache.Source(UUID.randomUUID(), 1, "Стенд", "Встреча в пятницу.");
    private final AiProvider.AnswerVariant variant = new AiProvider.AnswerVariant("main", "rag-v1");
    private final List<Citation> citations = List.of(new Citation(source.id(), source.version(), source.title(), source.text()));
    private final RagCache.Key key = new RagCache.Key(owner, null, "Когда встреча?", variant, List.of(source, otherSource));

    @Test void scopeCoversOwnerFiltersExactQuestionSelectedEvidencePromptAndModel() {
        var cache = new RagCache();
        var values = new ArrayList<Boolean>();
        assertThat(cache.read(key, () -> false, values::add, cancelled -> citations)).isEqualTo(citations);
        assertThat(cache.read(key, () -> false, values::add, cancelled -> fail("expected hit"))).isEqualTo(citations);
        for (var different : List.of(
                new RagCache.Key(UUID.randomUUID(), key.filters(), key.question(), variant, key.sources()),
                new RagCache.Key(owner, new Filters(null, null, null, true, null, null), key.question(), variant, key.sources()),
                new RagCache.Key(owner, null, "Когда встреча? ", variant, key.sources()),
                new RagCache.Key(owner, null, key.question(), new AiProvider.AnswerVariant("cheap", "rag-v1"), key.sources()),
                new RagCache.Key(owner, null, key.question(), new AiProvider.AnswerVariant("main", "rag-v2"), key.sources()),
                new RagCache.Key(owner, null, key.question(), variant, List.of(otherSource, source)),
                new RagCache.Key(owner, null, key.question(), variant, List.of(new RagCache.Source(source.id(), 2, source.title(), source.text()), otherSource)),
                new RagCache.Key(owner, null, key.question(), variant, List.of(new RagCache.Source(source.id(), 1, source.title(), "Встреча в субботу."), otherSource)))) {
            assertThat(cache.read(different, () -> false, values::add, cancelled -> List.of())).isEmpty();
        }
        assertThat(values).containsExactly(false, true, false, false, false, false, false, false, false, false);
    }

    @Test void expiresEvenAfterHitEvictsAndInvalidates() {
        var time = new AtomicLong();
        var cache = new RagCache(Duration.ofNanos(10), 1, 1, time::get);
        var miss = (java.util.function.Consumer<Boolean>) hit -> assertThat(hit).isFalse();
        cache.read(key, () -> false, miss, cancelled -> citations);
        time.set(9);
        cache.read(key, () -> false, hit -> assertThat(hit).isTrue(), cancelled -> fail("expected hit"));
        time.set(10);
        cache.read(key, () -> false, miss, cancelled -> citations);
        var another = new RagCache.Key(owner, null, "Когда?", variant, key.sources());
        cache.read(another, () -> false, miss, cancelled -> citations);
        cache.read(key, () -> false, miss, cancelled -> citations);
        cache.invalidate(owner, source.id());
        cache.read(key, () -> false, miss, cancelled -> citations);
    }

    @Test void failuresAndEmptyResultsAreNeverReused() {
        var cache = new RagCache();
        var miss = (java.util.function.Consumer<Boolean>) hit -> assertThat(hit).isFalse();
        var failure = new AiFailure("test");
        assertThatThrownBy(() -> cache.read(key, () -> false, miss, cancelled -> { throw failure; })).isSameAs(failure);
        cache.read(key, () -> false, miss, cancelled -> List.of());
        cache.read(key, () -> false, miss, cancelled -> citations);
    }

    @Test void duplicateSharesWorkButLeaderDisconnectDoesNotCancelActiveFollower() throws Exception {
        var cache = new RagCache(Duration.ofSeconds(60), 10, 1, System::nanoTime);
        var started = new CountDownLatch(1);
        var joined = new CountDownLatch(1);
        var release = new CountDownLatch(1);
        var cancelled = new AtomicBoolean();
        try (var workers = Executors.newVirtualThreadPerTaskExecutor()) {
            var leader = workers.submit(() -> cache.read(key, cancelled::get, hit -> assertThat(hit).isFalse(), sharedCancellation -> {
                started.countDown();
                waitFor(release);
                assertThat(sharedCancellation.getAsBoolean()).isFalse();
                return citations;
            }));
            try {
                waitFor(started);
                var follower = workers.submit(() -> cache.read(key, () -> false, hit -> {
                    assertThat(hit).isFalse();
                    joined.countDown();
                }, stop -> fail("duplicate load")));
                waitFor(joined);
                cancelled.set(true);
                var distinct = new RagCache.Key(owner, null, "Где встреча?", variant, key.sources());
                cache.read(distinct, () -> false, hit -> assertThat(hit).isFalse(), stop -> citations);
                // The in-flight limit lets unrelated requests bypass rather than enqueueing more keys.
                cache.read(distinct, () -> false, hit -> assertThat(hit).isFalse(), stop -> citations);
                release.countDown();
                assertThat(leader.get(2, TimeUnit.SECONDS)).isEmpty();
                assertThat(follower.get(2, TimeUnit.SECONDS)).isEqualTo(citations);
            } finally { release.countDown(); }
        }
    }

    @Test void cancelledFollowerLeavesSharedWorkAndDoesNotReceiveCitations() throws Exception {
        var cache = new RagCache();
        var started = new CountDownLatch(1);
        var joined = new CountDownLatch(1);
        var release = new CountDownLatch(1);
        var cancelled = new AtomicBoolean();
        try (var workers = Executors.newVirtualThreadPerTaskExecutor()) {
            var leader = workers.submit(() -> cache.read(key, () -> false, hit -> {}, stop -> {
                started.countDown();
                waitFor(release);
                assertThat(stop.getAsBoolean()).isFalse();
                return citations;
            }));
            try {
                waitFor(started);
                var follower = workers.submit(() -> cache.read(key, cancelled::get, hit -> joined.countDown(),
                        stop -> fail("duplicate load")));
                waitFor(joined);
                cancelled.set(true);
                assertThat(follower.get(2, TimeUnit.SECONDS)).isEmpty();
                assertThat(leader.isDone()).isFalse();
                release.countDown();
                assertThat(leader.get(2, TimeUnit.SECONDS)).isEqualTo(citations);
            } finally { release.countDown(); }
        }
    }

    private static void waitFor(CountDownLatch latch) {
        try { assertThat(latch.await(5, TimeUnit.SECONDS)).isTrue(); }
        catch (InterruptedException stopped) { Thread.currentThread().interrupt(); throw new AssertionError(stopped); }
    }
}
