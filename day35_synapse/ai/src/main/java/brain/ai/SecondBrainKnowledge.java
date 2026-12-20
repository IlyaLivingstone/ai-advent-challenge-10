package brain.ai;

import brain.Knowledge;
import brain.api.ChatMessage;
import brain.api.Citation;
import brain.api.ChunkRef;
import brain.api.EventType;
import brain.api.Hit;
import brain.api.Note;
import brain.api.Question;
import brain.api.Search;
import brain.api.StreamEvent;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.function.BooleanSupplier;
import java.util.function.Consumer;
import java.util.stream.Collectors;
import org.springframework.transaction.support.TransactionTemplate;

final class SecondBrainKnowledge implements Knowledge {
    private static final String NO_DATA = "В доступных заметках недостаточно данных для ответа.";
    private final KnowledgeStore store;
    private final TransactionTemplate tx;
    private final Embeddings embeddings;
    private final AiProvider provider;
    private final RagCache answers = new RagCache();

    SecondBrainKnowledge(KnowledgeStore store, TransactionTemplate tx, Embeddings embeddings, AiProvider provider) {
        this.store = store;
        this.tx = tx;
        this.embeddings = embeddings;
        this.provider = provider;
    }

    @Override public Enrichment process(UUID owner, Note note) {
        if (Boolean.TRUE.equals(note.privateNote())) throw unavailable();
        var chunks = split(note.text()).stream()
                .map(p -> new KnowledgeStore.Chunk(p, embed(p))).toList();
        tx.executeWithoutResult(status -> {
            if (!store.active(owner, note, true)) throw unavailable();
            store.replaceIndex(owner, note, chunks);
        });
        // Lock at the actual egress boundary; edits that committed first never reach DeepSeek.
        return tx.execute(status -> {
            if (!store.active(owner, note, false)) throw unavailable();
            return AiAnswers.enrichment(note.id(), note.text(), provider.enrich(note.text()));
        });
    }

    @Override public void forget(UUID owner, UUID id) {
        store.forget(owner, id);
        answers.invalidate(owner, id);
    }

    @Override public List<Hit> search(UUID owner, Search request) {
        return hits(retrieval(owner, request));
    }

    @Override public List<SearchEvidence> searchEvidence(UUID owner, Search request) {
        return retrieval(owner, request).stream().map(p -> new SearchEvidence(hit(p),
                p.ordinal() == null || p.ordinal() < 0 ? null : new ChunkRef(p.id(), p.version(), p.ordinal()))).toList();
    }

    private List<KnowledgeStore.Passage> retrieval(UUID owner, Search request) {
        var query = SearchQuery.normalize(request.query());
        int limit = request.limit() == null ? 20 : Math.clamp(request.limit(), 1, 50);
        return store.retrieve(owner, query, SearchQuery.embed(embeddings, query), request.filters(), null, limit,
                1 - SearchQuery.MIN_SIMILARITY);
    }

    @Override public List<Hit> related(UUID owner, UUID id) {
        return hits(store.related(owner, id));
    }

    @Override public List<ChatMessage> history(UUID owner, UUID threadId) { return store.history(owner, threadId); }

    @Override public void chat(UUID owner, Question request, Consumer<StreamEvent> emit, BooleanSupplier cancelled) {
        if (cancelled.getAsBoolean()) return;
        var question = SearchQuery.normalize(request.question());
        var queryVector = SearchQuery.embed(embeddings, question);
        var passages = store.retrieve(owner, question, queryVector, request.filters(), null, 6, 0.44);
        if (passages.isEmpty()) {
            passages = store.retrieve(owner, lexicalTerms(question), queryVector, request.filters(), null, 6, 0.44);
        }
        var candidates = passages;
        tx.executeWithoutResult(status -> {
            if (cancelled.getAsBoolean()) return;
            var sources = store.lockSources(owner, candidates, request.filters());
            if (!sources.isEmpty()) provider.checkAvailability();
            if (sources.isEmpty() || !provider.available()) {
                // No provider egress with empty evidence, and no free-text history without evidence.
                delta(emit, sources.isEmpty() ? NO_DATA : "Облачный ИИ не настроен.");
                return;
            }
            var key = new RagCache.Key(owner, request.filters(), request.question(),
                    provider.answerVariant(request.question(), sources.size()), sources.stream().map(RagCache.Source::new).toList());
            var citations = answers.read(key, cancelled, provider::answerCacheEvent, sharedCancelled -> {
                var result = provider.answer(request.question(), sources, sharedCancelled);
                if (sharedCancelled.getAsBoolean()) return List.of();
                try { return AiAnswers.citations(result, sources); }
                catch (AiFailure invalid) { return List.of(); }
            });
            if (cancelled.getAsBoolean() || Thread.currentThread().isInterrupted()) return;
            if (citations.isEmpty()) {
                delta(emit, NO_DATA);
                return;
            }
            var answer = citations.stream().map(Citation::quote).collect(Collectors.joining("\n\n"));
            // No model-generated prose ever escapes; emitted content is copied from checked sources.
            for (var citation : citations) {
                if (cancelled.getAsBoolean()) return;
                emit.accept(new StreamEvent(EventType.source, null, citation, null));
            }
            if (cancelled.getAsBoolean()) return;
            delta(emit, answer);
            if (!cancelled.getAsBoolean()) store.save(owner, request.threadId(), request.question(), answer, citations, sources);
        });
    }

    private static final java.util.Set<String> QUESTION_WORDS = java.util.Set.of(
            "какой", "какая", "какие", "какое", "когда", "почему", "сколько", "покажи", "найди", "расскажи",
            "ответь", "заметках", "заметки", "заметка", "который", "которые", "about", "when", "what", "which",
            "where", "could", "would", "should", "this", "that", "show", "tell", "please", "notes");

    private static String lexicalTerms(String text) {
        return java.util.regex.Pattern.compile("[\\p{L}\\p{N}]{4,}").matcher(text).results()
                .map(java.util.regex.MatchResult::group).map(v -> v.toLowerCase(java.util.Locale.ROOT))
                .filter(v -> !QUESTION_WORDS.contains(v) && !v.equals("or"))
                .distinct().limit(14).collect(Collectors.joining(" OR "));
    }

    private static void delta(Consumer<StreamEvent> emit, String answer) {
        emit.accept(new StreamEvent(EventType.delta, answer, null, null));
    }

    private float[] embed(String value) {
        try { return value.isBlank() ? null : embeddings.embed(value); }
        catch (AiFailure e) { return null; } // Preserve FTS even for a failed inference.
    }

    private static List<Hit> hits(List<KnowledgeStore.Passage> passages) {
        return passages.stream().map(SecondBrainKnowledge::hit).toList();
    }

    private static Hit hit(KnowledgeStore.Passage p) { return new Hit(p.id(), p.title(), p.text(), p.rank()); }

    private static AiFailure unavailable() { return new AiFailure("Редакция больше недоступна для обработки"); }

    static List<String> split(String text) {
        final int size = 800, overlap = 100;
        var result = new ArrayList<String>();
        for (int start = 0; start < text.length();) {
            int end = Math.min(start + size, text.length());
            if (end < text.length() && Character.isLowSurrogate(text.charAt(end))) end--;
            if (end < text.length()) {
                int boundary = end;
                while (boundary > end - 120 && !Character.isWhitespace(text.charAt(boundary - 1))) boundary--;
                if (boundary > end - 120) end = boundary;
            }
            var chunk = text.substring(start, end).strip();
            if (!chunk.isEmpty()) result.add(chunk);
            if (end == text.length()) break;
            start = end - overlap;
            if (Character.isLowSurrogate(text.charAt(start))) start++;
        }
        return result;
    }
}
