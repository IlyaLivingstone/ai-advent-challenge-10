package brain.ai;

import static org.assertj.core.api.Assertions.*;

import brain.HybridSearch;
import brain.Knowledge;
import brain.api.Filters;
import brain.api.Hit;
import brain.api.Note;
import brain.api.Processing;
import brain.api.Question;
import brain.api.Search;
import brain.api.StreamEvent;
import java.time.Instant;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.Arrays;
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

@EnabledIfEnvironmentVariable(named = "DAY35_TEST_PG_URL", matches = ".+")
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
                var v = new float[LocalBge.SIZE];
                v[value.contains("цветок") || value.contains("flower") ? 1 : 0] = 1;
                return v;
            }, provider);

    @BeforeAll static void migrate() {
        String location = System.getenv("DAY35_TEST_PG_URL");
        assertThat(location).matches("jdbc:postgresql://(?:127\\.0\\.0\\.1|localhost):[0-9]+/brain_day35_ai_test");
        String user = System.getenv().getOrDefault("DAY35_TEST_PG_USER", "postgres");
        String pass = System.getenv().getOrDefault("DAY35_TEST_PG_PASSWORD", "");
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

    @Test void hybridLibrarySearchKeepsOnlyCurrentVisibleVersionsAndDoesNotCallTheProvider() {
        var today = LocalDate.of(2026, 4, 4);
        var linked = add(owner, "Полину нужно поставить в очередь на детсад", false, false);
        var finance = add(owner, "Выплаты по ипотеке", false, false);
        var archive = add(owner, "Выплаты за январь", false, true);
        var hidden = add(owner, "Деньги", true, false);
        var foreign = add(other, "Деньги", false, false);
        index(owner, linked, 0, linked.text(), vector(0.30, Math.sqrt(0.91), 0));
        index(owner, finance, 0, finance.text(), vector(1, 0, 0));
        index(owner, finance, 1, finance.text(), vector(1, 0, 0));
        index(owner, archive, 0, archive.text(), vector(1, 0, 0));
        index(owner, hidden, 0, hidden.text(), vector(1, 0, 0));
        index(other, foreign, 0, foreign.text(), vector(1, 0, 0));
        var search = new LibrarySearch(db, text -> {
            var v = new float[LocalBge.SIZE];
            v[text.contains("ипотек") || text.contains("финансы") ? 0 : 1] = 1;
            return v;
        }, tx);
        var notes = new HybridSearch.Query("Деньги", "notes", "all", today);
        assertThat(search.search(owner, notes)).containsExactly(new HybridSearch.Match(finance.id(), 1, false));
        assertThat(search.search(owner, new HybridSearch.Query("Деньги", "notes", "archived", today)))
                .extracting(HybridSearch.Match::id).containsExactly(archive.id());
        db.update("UPDATE notes SET version=2,text='новое' WHERE id=?", finance.id());
        assertThat(search.search(owner, notes)).isEmpty();
        var lexical = new LibrarySearch(db, ignored -> null, tx);
        assertThat(lexical.search(owner, new HybridSearch.Query("Полина", "notes", "favorite", today)))
                .containsExactly(new HybridSearch.Match(linked.id(), 0, true));

        UUID task = UUID.randomUUID();
        db.update("""
                INSERT INTO tasks(id,owner_id,version,cursor,title,description,due_date,priority,done,note_id,updated_at)
                VALUES (?,?,1,1,'Напомнить Полине','Платёж по ипотеке',?,'NORMAL',false,?,now()),
                       (?,?,1,2,'Деньги',null,null,'NORMAL',false,?,now()),
                       (?,?,1,1,'Деньги',null,null,'NORMAL',false,null,now())
                """, task, owner, today, linked.id(), UUID.randomUUID(), owner, hidden.id(), UUID.randomUUID(), other);
        var tasks = new HybridSearch.Query("Деньги", "tasks", "active", today);
        assertThat(search.search(owner, tasks)).isEmpty();
        assertThat(lexical.search(owner, new HybridSearch.Query("Полина", "tasks", "today", today)))
                .containsExactly(new HybridSearch.Match(task, 0, true));
        search.indexNextTask();
        search.indexNextTask();
        assertThat(search.search(owner, tasks)).singleElement().satisfies(hit -> {
            assertThat(hit.id()).isEqualTo(task);
            assertThat(hit.semantic()).isCloseTo(0.75 + 0.25 * 0.30, within(0.00001));
            assertThat(hit.lexical()).isFalse();
        });
        db.update("UPDATE notes SET archived=true WHERE id=?", linked.id());
        assertThat(search.search(owner, tasks)).containsExactly(new HybridSearch.Match(task, 1, false));
        db.update("UPDATE notes SET archived=false WHERE id=?", linked.id());
        assertThat(search.search(owner, new HybridSearch.Query("Деньги", "tasks", "late", today))).isEmpty();
        db.update("UPDATE tasks SET version=2,description=null,done=true WHERE id=?", task);
        assertThat(search.search(owner, new HybridSearch.Query("Деньги", "tasks", "done", today))).isEmpty();
        assertThat(search.search(owner, new HybridSearch.Query("Полина", "tasks", "done", today)))
                .containsExactly(new HybridSearch.Match(task, 0, true));
        changeToPrivate(owner, linked);
        assertThat(db.queryForObject("SELECT count(*) FROM brain_task_search WHERE owner_id=?", Integer.class, owner)).isZero();
        db.update("UPDATE notes SET private_note=false WHERE id=?", linked.id());
        assertThat(db.queryForObject("SELECT count(*) FROM brain_task_search WHERE owner_id=?", Integer.class, owner)).isOne();
        db.update("UPDATE tasks SET deleted=true WHERE id=?", task);
        assertThat(db.queryForObject("SELECT count(*) FROM brain_task_search WHERE owner_id=?", Integer.class, owner)).isZero();
        assertThat(provider.sent).isEmpty();
    }

    @Test @EnabledIfEnvironmentVariable(named = "DAY35_TEST_MODEL_DIR", matches = ".+")
    void realBgeKeepsBudgetAndMortgageAboveAnIncidentalMention() throws Exception {
        try (var model = LocalBge.open(java.nio.file.Path.of(System.getenv("DAY35_TEST_MODEL_DIR")))) {
            var ids = new ArrayList<UUID>();
            for (String text : List.of("Семейный бюджет на декабрь", "План платежей по ипотеке",
                    "Время — деньги. Интересные цитаты", "Полину нужно поставить в очередь на детсад",
                    "Утепление бревенчатого дома")) {
                var note = add(owner, text, false, false);
                ids.add(note.id());
                var v = model.embed(text);
                index(owner, note, 0, text, java.util.stream.IntStream.range(0, v.length).mapToDouble(i -> v[i]).toArray());
            }
            var search = new LibrarySearch(db, model, tx);
            var hits = search.search(owner, new HybridSearch.Query("деньги", "notes", "all", LocalDate.now()));
            assertThat(hits).extracting(HybridSearch.Match::id).containsExactlyInAnyOrderElementsOf(ids.subList(0, 3));
            assertThat(hits.getLast().id()).isEqualTo(ids.get(2));
            for (String noisy : List.of("астрономия", "прививки", "лечение зубов", "погода", "отпуск в горах",
                    "курсы английского", "корм коту", "доставка еды")) {
                assertThat(search.search(owner, new HybridSearch.Query(noisy, "notes", "all", LocalDate.now())))
                        .as(noisy).isEmpty();
            }
            for (var pair : java.util.Map.of("стройка",4,"теплоизоляция",4,"детский сад",3,"садик",3).entrySet()) {
                assertThat(search.search(owner, new HybridSearch.Query(pair.getKey(), "notes", "all", LocalDate.now())))
                        .as(pair.getKey()).extracting(HybridSearch.Match::id).containsExactly(ids.get(pair.getValue()));
            }
            var party = add(owner,"Утренник в детском саду в пятницу",false,false);
            var v = model.embed(party.text());
            index(owner,party,0,party.text(),java.util.stream.IntStream.range(0,v.length).mapToDouble(i -> v[i]).toArray());
            db.update("UPDATE notes SET status='READY',context_terms=ARRAY['mos.ru'] WHERE id=?",ids.get(3));
            for (String portal : List.of("мос.ру","mos.ru")) {
                assertThat(search.search(owner,new HybridSearch.Query(portal,"notes","all",LocalDate.now())))
                        .extracting(HybridSearch.Match::id).containsExactly(ids.get(3));
            }
        }
    }

    @Test void speculativeServiceOnlyMatchesWholeLibraryQueriesAndNeverTriggersChat() {
        var note = add(owner, "Записать ребёнка в детский сад", false, false);
        db.update("UPDATE notes SET status='READY',context_terms=ARRAY['mos.ru','электронная очередь'] WHERE id=?",note.id());
        var search = new LibrarySearch(db, t -> null, tx);
        var q = new HybridSearch.Query("МОС.РУ","notes","all",LocalDate.now());
        assertThat(search.search(owner,q)).containsExactly(new HybridSearch.Match(note.id(),0,true));
        assertThat(search.search(other,q)).isEmpty();
        assertThat(search.search(owner,new HybridSearch.Query("очередь","notes","all",LocalDate.now()))).isEmpty();
        var local = new SecondBrainKnowledge(new KnowledgeStore(db),tx,t -> null,provider);
        local.chat(owner,new Question(thread,"mos.ru",null),event -> {},()->false);
        assertThat(provider.sent).isEmpty();
        changeToPrivate(owner,note);
        assertThat(search.search(owner,q)).isEmpty();
    }

    @Test void backfillUsesOnlyLocalFieldsAndHintsNeverBecomeEvidence() {
        var note = add(owner,"Запись в детский сад открывается в апреле.",false,false);
        db.update("UPDATE notes SET status='READY',search_terms=ARRAY['мос.ру','электронная очередь'] WHERE id=?",note.id());
        var search = new LibrarySearch(db, text -> {
            var v = new float[LocalBge.SIZE];
            v[text.contains("очередь") ? 1 : 0] = 1;
            return v;
        },tx);
        var lexical = new LibrarySearch(db, text -> null,tx);
        var query = new HybridSearch.Query("mos.ru","notes","all",LocalDate.now());
        assertThat(lexical.search(owner,query)).containsExactly(new HybridSearch.Match(note.id(),0,true));
        // The worker claims globally, including READY rows left by other test owners.
        db.update("UPDATE brain_note_search SET retry_at='2000-01-01' WHERE note_id=?",note.id());
        search.indexNextNote();
        assertThat(db.queryForObject("SELECT vector_dims(embedding) FROM brain_note_search WHERE note_id=? AND retry_at IS NULL",
                Integer.class,note.id())).isEqualTo(1024);
        assertThat(provider.sent).isEmpty();
        assertThat(lexical.search(other,query)).isEmpty();
        var local = new SecondBrainKnowledge(new KnowledgeStore(db),tx,t -> null,provider);
        var events = new ArrayList<StreamEvent>();
        local.chat(owner,new Question(thread,"МОС.РУ",null),events::add,()->false);
        assertThat(provider.sent).containsExactly(note.text());
        changeToPrivate(owner,note);
        assertThat(search.search(owner,query)).isEmpty();
        assertThat(db.queryForObject("SELECT count(*) FROM brain_note_search WHERE note_id=?",Integer.class,note.id())).isZero();
    }

    @Test void linkedTasksMatchCurrentParentTagsWithoutEmbeddings() {
        var note = add(owner,"Запись в детский сад",false,false);
        index(owner,note,0,note.text(),vector(1,0,0));
        db.update("UPDATE notes SET tags=ARRAY['марина','очередь'] WHERE id=?",note.id());
        var a = UUID.randomUUID();
        var b = UUID.randomUUID();
        db.update("""
                INSERT INTO tasks(id,owner_id,version,cursor,title,priority,done,note_id,updated_at)
                VALUES (?,?,1,1,'Регистрация','NORMAL',false,?,now()),
                       (?,?,1,2,'Проверить статус на мосру','NORMAL',false,?,now()),
                       (?,?,1,3,'Другая задача','NORMAL',false,null,now())
                """,a,owner,note.id(),b,owner,note.id(),UUID.randomUUID(),owner);
        var search = new LibrarySearch(db,t -> null,tx);
        var tag = new HybridSearch.Query("Марина","tasks","active",LocalDate.now());
        assertThat(search.search(owner,tag)).extracting(HybridSearch.Match::id).containsExactlyInAnyOrder(a,b);
        assertThat(search.search(other,tag)).isEmpty();
        for (String topic : List.of("садик", "детский сад", "запись")) {
            assertThat(search.search(owner,new HybridSearch.Query(topic,"tasks","active",LocalDate.now())))
                    .extracting(HybridSearch.Match::id).containsExactlyInAnyOrder(a,b);
        }
        for (String portal : List.of("мосру","мос.ру","mos.ru")) {
            assertThat(search.search(owner,new HybridSearch.Query(portal,"notes","all",LocalDate.now())))
                    .extracting(HybridSearch.Match::id).containsExactly(note.id());
            assertThat(search.search(owner,new HybridSearch.Query(portal,"tasks","active",LocalDate.now())))
                    .extracting(HybridSearch.Match::id).containsExactly(b);
        }
        db.update("UPDATE notes SET tags='{}' WHERE id=?",note.id());
        assertThat(search.search(owner,tag)).isEmpty();
        db.update("UPDATE notes SET archived=true WHERE id=?",note.id());
        assertThat(search.search(owner,new HybridSearch.Query("садик","tasks","active",LocalDate.now()))).isEmpty();
        // Do not leave pending tasks in the shared indexer's queue.
        db.update("DELETE FROM tasks WHERE owner_id=?",owner);
    }

    @Test void contextRescuesBorderlineTasksButNotUnrelatedSiblingsAndDoesNotRewriteTaskVectors() {
        var source = add(owner, "Строительство", false, false);
        index(owner, source, 0, source.text(), vector(1,0,0));
        var linked = UUID.randomUUID();
        var alone = UUID.randomUUID();
        db.update("""
                INSERT INTO tasks(id,owner_id,version,cursor,title,priority,done,note_id,updated_at)
                VALUES (?,?,1,1,'Материалы','NORMAL',false,?,now()),
                       (?,?,1,2,'Обед','NORMAL',false,?,now()),
                       (?,?,1,3,'Доски','NORMAL',false,null,now())
                """,linked,owner,source.id(),UUID.randomUUID(),owner,source.id(),alone,owner);
        var search = new LibrarySearch(db, text -> {
            var v = new float[Embeddings.SIZE];
            v[0] = switch (text) { case "Материалы" -> 0.48f; case "Обед" -> 0.1f; case "Доски" -> 0.58f; default -> 1; };
            v[1] = (float)Math.sqrt(1-v[0]*v[0]);
            return v;
        },tx);
        for (int i=0; i<3; i++) search.indexNextTask();
        var q = new HybridSearch.Query("стройка","tasks","active",LocalDate.now());
        assertThat(search.search(owner,q)).extracting(HybridSearch.Match::id).containsExactly(linked,alone);
        db.update("UPDATE notes SET version=2,text='Новый текст' WHERE id=?",source.id());
        assertThat(search.search(owner,q)).extracting(HybridSearch.Match::id).containsExactly(alone);
        assertThat(db.queryForObject("SELECT count(*) FROM brain_task_search WHERE owner_id=? AND embeddings IS NOT NULL AND retry_at IS NULL",
                Integer.class,owner)).isEqualTo(3);
    }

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
        provider.invalid = false;
        events.clear();
        knowledge.chat(owner, new Question(thread, "flower", null), events::add, () -> false);
        assertThat(events.getFirst().citation().quote()).isIn("Ландыш цветок", "Роза цветок");
    }

    @Test void cacheRevalidatesEvidenceBeforeHitAndEveryThreadSavesItsOwnTurn() {
        var first = add(owner, "Орбита: окно в среду.", false, false);
        var foreign = add(other, "Орбита: чужое окно в четверг.", false, false);
        index(owner, first, 0, first.text(), vector(1, 0, 0));
        index(other, foreign, 0, foreign.text(), vector(1, 0, 0));
        var secondThread = UUID.randomUUID();
        var events = new ArrayList<StreamEvent>();
        knowledge.chat(owner, new Question(thread, "Орбита", null), events::add, () -> false);
        var cold = List.copyOf(events);
        events.clear();
        knowledge.chat(owner, new Question(secondThread, "Орбита", null), events::add, () -> false);
        assertThat(events).isEqualTo(cold);
        assertThat(provider.sent).containsExactly(first.text());
        assertThat(knowledge.history(owner, thread)).hasSize(2);
        assertThat(knowledge.history(owner, secondThread)).hasSize(2);

        events.clear();
        knowledge.chat(other, new Question(thread, "Орбита", null), events::add, () -> false);
        assertThat(events.getFirst().citation().quote()).isEqualTo(foreign.text());
        assertThat(provider.sent).containsExactly(first.text(), foreign.text());

        String revised = "Орбита: окно в пятницу.";
        db.update("UPDATE notes SET version=2,text=?,title='Новое окно' WHERE owner_id=? AND id=?", revised, owner, first.id());
        new KnowledgeStore(db).replaceIndex(owner, first.id(), 2, List.of(new KnowledgeStore.Chunk(revised, null)));
        events.clear();
        knowledge.chat(owner, new Question(thread, "Орбита", null), events::add, () -> false);
        assertThat(provider.sent).containsExactly(first.text(), foreign.text(), revised);
        assertThat(events.getFirst().citation()).isEqualTo(new brain.api.Citation(first.id(), 2L, "Новое окно", revised));

        changeToPrivate(owner, first);
        events.clear();
        knowledge.chat(owner, new Question(thread, "Орбита", null), events::add, () -> false);
        assertThat(provider.sent).hasSize(3);
        assertThat(events).singleElement().satisfies(e -> assertThat(e.citation()).isNull());
    }

    @Test void relatedRanksMeaningNotSharedWordsAndUsesLatePassages() {
        String early = "Смета закупок канцелярских принадлежностей. ".repeat(36).strip();
        String late = "Ключ от квартиры потерялся, пришлось вызвать слесаря для вскрытия двери.";
        var source = add(owner, early + "\n\n" + late, false, false);
        assertThat(source.text().indexOf(late)).isGreaterThan(1200);
        index(owner, source, 0, early.substring(0, 750), vector(0, 0, 1));
        index(owner, source, 1, early.substring(650, 1400), vector(0, 0, 1));
        index(owner, source, 2, late, vector(1, 0, 0));

        String intro = "Запись оставлена в четверг.";
        String best = "Не могу попасть домой без отмычки: потребуется помощь мастера по замкам.";
        var paraphrase = add(owner, intro + "\n\n" + best, false, false);
        index(owner, paraphrase, 0, intro, vector(0, 1, 0));
        index(owner, paraphrase, 1, best, vector(0.98, 0.20, 0));

        var homonym = add(owner, "Из-под камней пробивается холодный ключ с чистой родниковой водой.", false, false);
        index(owner, homonym, 0, homonym.text(), vector(0, 1, 0));
        var weak = add(owner, "Контакты столярной мастерской.", false, false);
        index(owner, weak, 0, weak.text(), vector(0.54, Math.sqrt(1 - 0.54 * 0.54), 0));

        assertThat(relatedOnly().related(owner, source.id())).singleElement().satisfies(hit -> {
            assertThat(hit.id()).isEqualTo(paraphrase.id());
            assertThat(hit.excerpt()).isEqualTo(best);
        });
    }

    @Test void relatedRanksCoverageAboveSinglePeakAndSupportsShortNotes() {
        String first = "Оплата госпошлины.", second = "Продление загранпаспорта.";
        var source = add(owner, first + "\n\n" + second, false, false);
        index(owner, source, 0, first, vector(1, 0, 0));
        index(owner, source, 1, second, vector(0, 1, 0));

        String fee = "Перечисление обязательного сбора.", passport = "Обновление документа для поездок за границу.";
        var broad = add(owner, fee + "\n\n" + passport, false, false);
        index(owner, broad, 0, fee, vector(1, 0, 0));
        index(owner, broad, 1, passport, vector(0, 1, 0));
        var shortNote = add(owner, "Визит", false, false);
        index(owner, shortNote, 0, shortNote.text(), vector(0, 1, 0));

        var hits = relatedOnly().related(owner, source.id());
        assertThat(hits).extracting(Hit::id).containsExactly(broad.id(), shortNote.id());
        assertThat(hits.getFirst().score()).isGreaterThan(hits.getLast().score());

        var anotherShort = add(owner, "Приём", false, false);
        index(owner, anotherShort, 0, anotherShort.text(), vector(0, 1, 0));
        assertThat(relatedOnly().related(owner, shortNote.id())).extracting(Hit::id).contains(anotherShort.id());
    }

    @Test void relatedHasNoLexicalFallbackWhenEitherSideLacksUsableVectors() {
        var valid = add(owner, "Ремонт велосипеда.", false, false);
        index(owner, valid, 0, valid.text(), vector(1, 0, 0));
        var unindexed = add(owner, "Ремонт велосипеда в субботу.", false, false);
        var nullVector = add(owner, "Ремонт велосипеда возле дома.", false, false);
        index(owner, nullVector, 0, nullVector.text(), null);
        var zeroVector = add(owner, "Ремонт велосипеда на даче.", false, false);
        index(owner, zeroVector, 0, zeroVector.text(), vector(0, 0, 0));

        var related = relatedOnly();
        for (var note : List.of(valid, unindexed, nullVector, zeroVector)) {
            assertThat(related.related(owner, note.id())).as("note %s", note.text()).isEmpty();
        }
    }

    @Test void relatedLimitsDistinctNotesAfterRankingChunks() {
        var source = add(owner, "Руководство по настройке звука.", false, false);
        index(owner, source, 0, source.text(), vector(1, 0, 0));
        var expected = new ArrayList<UUID>();
        // Insert worst first and give the best note enough qualifying chunks to consume the whole limit.
        for (int i = 7; i >= 1; i--) {
            var candidate = add(owner, "Подключение аппаратуры. Шаг " + i, false, false);
            double similarity = 1 - i * 0.02;
            for (int j = 0; j < (i == 1 ? 8 : 1); j++) {
                index(owner, candidate, j, candidate.text(), vector(similarity, Math.sqrt(1 - similarity * similarity), 0));
            }
            if (i <= 5) expected.addFirst(candidate.id());
        }

        assertThat(relatedOnly().related(owner, source.id())).extracting(Hit::id)
                .containsExactlyElementsOf(expected);
    }

    @Test void relatedRequiresBothNotesToBeVisibleCurrentAndOwned() {
        var source = add(owner, "План экспедиции.", false, false);
        var current = add(owner, "Маршрут поездки.", false, false);
        var privateNote = add(owner, "Личный маршрут.", true, false);
        var archived = add(owner, "Архивный маршрут.", false, true);
        var deleted = add(owner, "Удалённый маршрут.", false, false);
        var stale = add(owner, "Старая версия маршрута.", false, false);
        var foreign = add(other, "Чужой маршрут.", false, false);
        var foreignPeer = add(other, "Маршрут второго пользователя.", false, false);
        for (var note : List.of(source, current, privateNote, archived, deleted, stale)) {
            index(owner, note, 0, note.text(), vector(1, 0, 0));
        }
        index(other, foreign, 0, foreign.text(), vector(1, 0, 0));
        index(other, foreignPeer, 0, foreignPeer.text(), vector(1, 0, 0));
        db.update("UPDATE notes SET deleted=true WHERE owner_id=? AND id=?", owner, deleted.id());
        db.update("UPDATE notes SET version=2, text=? WHERE owner_id=? AND id=?", "Новый маршрут.", owner, stale.id());

        var related = relatedOnly();
        assertThat(related.related(owner, source.id())).extracting(Hit::id).containsExactly(current.id());
        assertThat(related.related(other, foreign.id())).extracting(Hit::id).containsExactly(foreignPeer.id());
        for (var note : List.of(privateNote, archived, deleted, stale, foreign)) {
            assertThat(related.related(owner, note.id())).as("invisible source %s", note.text()).isEmpty();
        }
        assertThat(related.related(other, source.id())).isEmpty();

        db.update("UPDATE notes SET version=2 WHERE owner_id=? AND id=?", owner, source.id());
        assertThat(related.related(owner, source.id())).isEmpty();
    }

    private static Knowledge relatedOnly() {
        return new SecondBrainKnowledge(new KnowledgeStore(db), tx, value -> {
            throw new AssertionError("related must use stored vectors, not embed at request time");
        }, null); // No provider of any kind is available to related.
    }

    private static double[] vector(double first, double second, double third) {
        var vector = new double[LocalBge.SIZE];
        vector[0] = first;
        vector[1] = second;
        vector[2] = third;
        return vector;
    }

    private static void index(UUID owner, Note note, int ordinal, String passage, double[] vector) {
        db.update("""
                INSERT INTO brain_chunks (owner_id,note_id,version,ordinal,passage,embedding)
                VALUES (?,?,?,?,?,?::vector)
                """, owner, note.id(), note.version(), ordinal, passage, vector == null ? null : Arrays.toString(vector));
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
