package brain.ai;

import static org.assertj.core.api.Assertions.*;

import brain.api.Filters;
import brain.api.Note;
import brain.api.Processing;
import brain.api.Question;
import brain.api.Search;
import brain.api.StreamEvent;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.TimeUnit;
import java.util.function.BooleanSupplier;
import org.flywaydb.core.Flyway;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DataSourceTransactionManager;
import org.springframework.jdbc.datasource.DriverManagerDataSource;
import org.springframework.transaction.support.TransactionTemplate;

@EnabledIfEnvironmentVariable(named = "BRAIN_TEST_PG_URL", matches = ".+")
class KnowledgePostgresTest {
    private static JdbcTemplate db;
    private static TransactionTemplate tx;
    private static Flyway flyway;
    private static final Instant NOW = Instant.parse("2026-04-04T12:00:00Z");
    private final UUID owner = UUID.randomUUID();
    private final UUID other = UUID.randomUUID();
    private final UUID thread = UUID.randomUUID();
    private final RecordingProvider provider = new RecordingProvider();
    private final SecondBrainKnowledge knowledge = new SecondBrainKnowledge(new KnowledgeStore(db), tx,
            value -> {
                var v = new float[384];
                v[value.contains("цветок") || value.contains("flower") ? 1 : 0] = 1;
                return v;
            }, provider);

    @BeforeAll static void migrate() {
        String location = System.getenv("BRAIN_TEST_PG_URL");
        assertThat(location).matches("jdbc:postgresql://(?:127\\.0\\.0\\.1|localhost):[0-9]+/brain_ai_test");
        String user = System.getenv().getOrDefault("BRAIN_TEST_PG_USER", "postgres");
        String pass = System.getenv().getOrDefault("BRAIN_TEST_PG_PASSWORD", "");
        String schema = "brain_ai_test_" + UUID.randomUUID().toString().replace("-", "");
        // The dedicated loopback scratch database must have pgvector in public.
        var ds = new DriverManagerDataSource(location + "?currentSchema=" + schema + ",public", user, pass);
        flyway = Flyway.configure().dataSource(ds).schemas(schema).defaultSchema(schema).cleanDisabled(false)
                .locations("filesystem:../backend/src/main/resources/db/migration", "classpath:db/migration").load();
        flyway.migrate();
        db = new JdbcTemplate(ds);
        tx = new TransactionTemplate(new DataSourceTransactionManager(ds));
    }

    @AfterAll static void clean() { if (flyway != null) flyway.clean(); }

    @Test void scopeFiltersVersionsRetryAndVerifiedHistory() {
        var publicNote = add(owner, "Орбита: сигнал отправлен в полдень.", false, false);
        var archive = add(owner, "Орбита: архивный сигнал.", false, true);
        var privateNote = add(owner, "Орбита: PRIVATE_MARKER.", true, false);
        var foreign = add(other, "Орбита: FOREIGN_MARKER.", false, false);
        provider.fail = true;
        assertThatThrownBy(() -> knowledge.process(owner, publicNote)).isInstanceOf(AiFailure.class);
        assertThat(knowledge.search(owner, new Search("Орбита", null, null))).extracting(h -> h.id())
                .containsExactly(publicNote.id());
        provider.fail = false;
        assertThat(knowledge.process(owner, publicNote).title()).isEqualTo("Сигнал");
        assertThat(knowledge.process(owner, publicNote).title()).isEqualTo("Сигнал");
        assertThat(db.queryForObject("SELECT count(*) FROM brain_chunks WHERE owner_id=? AND note_id=?", Integer.class,
                owner, publicNote.id())).isEqualTo(1);
        knowledge.process(owner, archive);
        knowledge.process(other, foreign);
        int before = provider.sent.size();
        assertThatThrownBy(() -> knowledge.process(owner, privateNote)).isInstanceOf(AiFailure.class);
        assertThatThrownBy(() -> knowledge.process(owner, foreign)).isInstanceOf(AiFailure.class);
        assertThat(provider.sent).hasSize(before);
        assertThat(knowledge.search(owner, new Search("Орбита", new Filters(List.of("test"), "cat", true, true,
                NOW, NOW.plusSeconds(1)), 4))).extracting(h -> h.id()).containsExactly(archive.id());
        assertThat(knowledge.search(owner, new Search("Орбита", new Filters(List.of("no"), "cat", true, true,
                NOW, NOW.plusSeconds(1)), 4))).isEmpty();
        assertThat(knowledge.search(owner, new Search("Орбита", new Filters(null, null, null, null, null, NOW), 4))).isEmpty();
        assertThat(knowledge.search(owner, new Search("Орбита", null, 4))).extracting(h -> h.id()).containsExactly(publicNote.id());

        var events = new ArrayList<StreamEvent>();
        knowledge.chat(owner, new Question(thread, "Орбита", null), events::add, () -> false);
        assertThat(events).hasSize(2);
        assertThat(events.getFirst().citation().quote()).isEqualTo(publicNote.text());
        assertThat(provider.sent.getLast()).isEqualTo(publicNote.text());
        assertThat(knowledge.history(owner, thread)).extracting(m -> m.role()).containsExactly("user", "assistant");
        assertThat(knowledge.history(other, thread)).isEmpty();

        // An ordinary edit or privacy toggle uses the same transaction protocol as the backend.
        changeToPrivate(owner, publicNote);
        assertThat(knowledge.history(owner, thread)).isEmpty();
        assertThat(knowledge.search(owner, new Search("Орбита", null, 4))).isEmpty();
        assertThatThrownBy(() -> knowledge.process(owner, publicNote)).isInstanceOf(AiFailure.class);
        int sent = provider.sent.size();
        events.clear();
        knowledge.chat(owner, new Question(thread, "цветок", null), events::add, () -> false);
        assertThat(events).singleElement().satisfies(e -> assertThat(e.text()).contains("недостаточно"));
        assertThat(provider.sent).hasSize(sent);
    }

    @Test void semanticRankAndCancelledOrInvalidAnswersDoNotPersist() {
        var flower = add(owner, "Ландыш цветок", false, false);
        var otherFlower = add(owner, "Роза цветок", false, false);
        knowledge.process(owner, flower);
        knowledge.process(owner, otherFlower);
        assertThat(knowledge.search(owner, new Search("flower", null, null))).extracting(h -> h.id())
                .containsExactlyInAnyOrder(flower.id(), otherFlower.id());
        assertThat(knowledge.related(owner, flower.id())).extracting(h -> h.id()).containsExactly(otherFlower.id());
        var events = new ArrayList<StreamEvent>();
        var cancelled = new java.util.concurrent.atomic.AtomicBoolean();
        provider.onAnswer = () -> cancelled.set(true);
        knowledge.chat(owner, new Question(thread, "flower", null), events::add, cancelled::get);
        assertThat(events).isEmpty();
        assertThat(knowledge.history(owner, thread)).isEmpty();
        provider.onAnswer = () -> {};
        provider.invalid = true;
        knowledge.chat(owner, new Question(thread, "flower", null), events::add, () -> false);
        assertThat(events).singleElement().satisfies(e -> assertThat(e.text()).contains("недостаточно"));
        assertThat(knowledge.history(owner, thread)).isEmpty();
    }

    @Test void editRacingWithCloudCallPurgesCommittedHistory() throws Exception {
        var note = add(owner, "Ландыш цветок", false, false);
        knowledge.process(owner, note);
        var egress = new java.util.concurrent.CountDownLatch(1);
        var release = new java.util.concurrent.CountDownLatch(1);
        provider.onAnswer = () -> {
            egress.countDown();
            try {
                if (!release.await(10, TimeUnit.SECONDS)) throw new AssertionError("Release not signalled");
            } catch (InterruptedException e) { throw new AssertionError(e); }
        };
        try (var pool = java.util.concurrent.Executors.newFixedThreadPool(2)) {
            var chat = pool.submit(() -> knowledge.chat(owner, new Question(thread, "flower", null), e -> {}, () -> false));
            assertThat(egress.await(5, TimeUnit.SECONDS)).isTrue();
            var change = pool.submit(() -> changeToPrivate(owner, note));
            try {
                assertThatThrownBy(() -> change.get(400, TimeUnit.MILLISECONDS)).isInstanceOf(java.util.concurrent.TimeoutException.class);
            } finally { release.countDown(); }
            chat.get(5, TimeUnit.SECONDS);
            change.get(5, TimeUnit.SECONDS);
        }
        assertThat(knowledge.history(owner, thread)).isEmpty();
        assertThat(knowledge.search(owner, new Search("flower", null, null))).isEmpty();
    }

    private static void changeToPrivate(UUID owner, Note note) {
        tx.executeWithoutResult(status -> {
            db.queryForObject("SELECT version FROM notes WHERE owner_id=? AND id=? FOR UPDATE", Long.class, owner, note.id());
            new KnowledgeStore(db).forget(owner, note.id());
            db.update("UPDATE notes SET version=version+1, private_note=true WHERE owner_id=? AND id=?", owner, note.id());
        });
    }

    private Note add(UUID user, String text, boolean isPrivate, boolean archived) {
        db.update("INSERT INTO brain_users (id,email,password_hash) VALUES (?,?,?) ON CONFLICT DO NOTHING", user,
                user + "@example.invalid", "synthetic");
        UUID id = UUID.randomUUID();
        db.update("""
                INSERT INTO notes (id,owner_id,version,cursor,text,tags,category,private_note,archived,favorite,status,created_at,updated_at)
                VALUES (?,?,1,1+(SELECT count(*) FROM notes WHERE owner_id=?),?,ARRAY['test'],'cat',?,?,true,'PENDING',?,?)
                """, id, user, user, text, isPrivate, archived, java.sql.Timestamp.from(NOW), java.sql.Timestamp.from(NOW));
        return new Note(id, 1L, NOW, NOW, text, null, List.of("test"), "cat", true, archived, isPrivate,
                List.of(), null, Processing.PENDING, null);
    }

    private static final class RecordingProvider implements AiProvider {
        final List<String> sent = new ArrayList<>();
        boolean fail;
        boolean invalid;
        Runnable onAnswer = () -> {};
        @Override public boolean available() { return true; }
        @Override public String enrich(String note) {
            sent.add(note);
            if (fail) throw new AiFailure("Ошибка провайдера");
            return "{\"title\":\"Сигнал\",\"summary\":\"Факт\",\"tags\":[],\"category\":\"cat\",\"tasks\":[]}";
        }
        @Override public String answer(String question, List<KnowledgeStore.Passage> sources, BooleanSupplier cancelled) {
            var first = sources.getFirst().text();
            sent.add(first);
            onAnswer.run();
            return "{\"segments\":[{\"source\":1,\"quote\":" + AiAnswers.json(invalid ? "Выдумка" : first) + "}]}";
        }
    }
}
