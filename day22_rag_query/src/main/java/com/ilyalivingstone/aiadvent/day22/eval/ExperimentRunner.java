package com.ilyalivingstone.aiadvent.day22.eval;

import com.ilyalivingstone.aiadvent.day22.llm.AskResult;
import com.ilyalivingstone.aiadvent.day22.llm.AskService;
import com.ilyalivingstone.aiadvent.day22.llm.LlmClient;
import com.ilyalivingstone.aiadvent.day22.llm.LlmException;
import com.ilyalivingstone.aiadvent.day22.llm.LlmSettings;
import com.ilyalivingstone.aiadvent.day22.llm.RagMode;
import com.ilyalivingstone.aiadvent.day22.retrieval.HybridRetriever;
import com.ilyalivingstone.aiadvent.day22.retrieval.RetrievalConfig;
import com.ilyalivingstone.aiadvent.day22.retrieval.RetrievalException;
import com.ilyalivingstone.aiadvent.day22.retrieval.Retriever;
import com.ilyalivingstone.aiadvent.day22.retrieval.SearchHit;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Objects;

/**
 * Прогон эксперимента Day 22: retrieval по каждому вопросу один раз и по
 * одному LLM-вызову на режим.
 *
 * <p>Evidence пишется по файлам, поэтому {@code --resume} не повторяет уже
 * успешно сохранённые пары {@code (question_id, mode)}: платный вызов не
 * дублируется. Ошибка API сохраняется как {@code error}, а не превращается в
 * выдуманный ответ; успешные ответы остаются нетронутыми.</p>
 *
 * <p>Retrieval одного вопроса кэшируется обёрткой {@link CachingRetriever},
 * поэтому {@link AskService} в режиме RAG использует ровно тот же top-k,
 * который записан в retrieval evidence.</p>
 */
public final class ExperimentRunner {

    /** Параметры прогона; retriever уже открыт и принадлежит вызывающему. */
    public record Request(
            QuestionSet questions,
            String questionsFileDisplay,
            HybridRetriever retriever,
            String indexKey,
            RetrievalConfig retrieval,
            List<RagMode> modes,
            boolean retrievalOnly,
            LlmClient llm,
            LlmSettings llmSettings,
            Path outDir,
            boolean resume,
            String experimentId) {

        public Request {
            Objects.requireNonNull(questions, "questions");
            Objects.requireNonNull(retriever, "retriever");
            Objects.requireNonNull(indexKey, "indexKey");
            Objects.requireNonNull(retrieval, "retrieval");
            modes = List.copyOf(Objects.requireNonNull(modes, "modes"));
            if (modes.isEmpty()) {
                throw new IllegalArgumentException("modes must not be empty");
            }
            if (!retrievalOnly && llm == null) {
                throw new IllegalArgumentException("llm is required unless retrievalOnly");
            }
            Objects.requireNonNull(llmSettings, "llmSettings");
            Objects.requireNonNull(outDir, "outDir");
            if (experimentId == null || experimentId.isBlank()) {
                throw new IllegalArgumentException("experimentId must not be blank");
            }
        }
    }

    /** Итог прогона для CLI и тестов. */
    public record Outcome(
            EvalEvidence.Manifest manifest,
            List<RetrievalMetrics.QuestionResult> retrieval,
            int retrievalWritten,
            int retrievalReused,
            int answersWritten,
            int answersReused,
            int errors,
            List<String> failedPairs) {

        public Outcome {
            retrieval = List.copyOf(retrieval);
            failedPairs = List.copyOf(failedPairs);
        }

        public RetrievalMetrics.Aggregate aggregate() {
            return RetrievalMetrics.aggregate(retrieval);
        }
    }

    private final Request request;

    public ExperimentRunner(Request request) {
        this.request = Objects.requireNonNull(request, "request");
    }

    public Outcome run() throws IOException, RetrievalException, LlmException {
        Path retrievalDir = request.outDir().resolve("retrieval");
        Path answersDir = request.outDir().resolve("answers");
        Files.createDirectories(retrievalDir);
        if (!request.retrievalOnly()) {
            Files.createDirectories(answersDir);
        }

        List<RetrievalMetrics.QuestionResult> retrieval = new ArrayList<>();
        int retrievalWritten = 0;
        int retrievalReused = 0;
        int answersWritten = 0;
        int answersReused = 0;
        int errors = 0;
        List<String> failedPairs = new ArrayList<>();
        CachingRetriever cache = new CachingRetriever(request.retriever());
        LlmException fatal = null;

        for (Question question : request.questions().questions()) {
            Path retrievalFile = retrievalDir.resolve(question.id() + ".json");
            List<RagMode> missing = new ArrayList<>();
            for (RagMode mode : request.modes()) {
                Path file = answersDir.resolve(answerFileName(question.id(), mode));
                if (!request.retrievalOnly()
                        && !(request.resume() && EvalEvidence.answerValid(file, question.id(), mode))) {
                    missing.add(mode);
                }
            }
            boolean retrievalValid = EvalEvidence.retrievalEvidenceValid(
                    retrievalFile, request.indexKey(), request.retrieval().topK());

            if (request.retrievalOnly() && request.resume() && retrievalValid) {
                retrievalReused++;
                retrieval.add(RetrievalMetrics.evaluate(question.id(),
                        EvalEvidence.readTopIds(retrievalFile),
                        question.goldFor(request.indexKey()).requiredChunkIds()));
                System.out.println("[" + question.id() + "] retrieval: reused");
                continue;
            }
            if (!request.retrievalOnly() && request.resume() && missing.isEmpty() && retrievalValid) {
                answersReused += request.modes().size();
                retrievalReused++;
                retrieval.add(RetrievalMetrics.evaluate(question.id(),
                        EvalEvidence.readTopIds(retrievalFile),
                        question.goldFor(request.indexKey()).requiredChunkIds()));
                System.out.println("[" + question.id() + "] reuse: retrieval и ответы уже сохранены");
                continue;
            }

            List<SearchHit> hits = request.retriever().retrieve(
                    question.question(), request.retrieval().topK());
            List<String> topIds = hits.stream().map(SearchHit::chunkId).toList();
            RetrievalMetrics.QuestionResult metrics = RetrievalMetrics.evaluate(
                    question.id(), topIds, question.goldFor(request.indexKey()).requiredChunkIds());
            retrieval.add(metrics);
            if (!retrievalValid) {
                EvalEvidence.writeRetrieval(retrievalFile, request.experimentId(), question,
                        request.retriever().indexId(), request.indexKey(),
                        request.retrieval().topK(), request.retrieval(), hits, metrics);
                retrievalWritten++;
                System.out.println("[" + question.id() + "] retrieval: ranks=" + metrics.requiredRanks()
                        + " hit@5=" + yesNo(metrics.hitAt5())
                        + " coverage@5=" + yesNo(metrics.coverageAt5()));
            } else {
                retrievalReused++;
            }

            if (request.retrievalOnly()) {
                continue;
            }

            cache.seed(question.question(), request.retrieval().topK(), hits);
            AskService service = new AskService(cache, request.llm(), request.llmSettings());
            for (RagMode mode : request.modes()) {
                Path answerFile = answersDir.resolve(answerFileName(question.id(), mode));
                if (request.resume() && EvalEvidence.answerValid(answerFile, question.id(), mode)) {
                    answersReused++;
                    continue;
                }
                long started = System.nanoTime();
                try {
                    AskResult result = service.ask(question.question(), question.id(), mode,
                            request.retrieval().topK());
                    EvalEvidence.writeAnswer(answerFile, request.experimentId(), request.indexKey(),
                            result, request.llmSettings());
                    answersWritten++;
                    long elapsedMs = (System.nanoTime() - started) / 1_000_000L;
                    System.out.printf(Locale.ROOT,
                            "[%s] %s: ok model=%s latency_ms=%d citations=%s elapsed_ms=%d%n",
                            question.id(), mode.cliValue(), result.response().model(),
                            result.response().latencyMs(), result.response().citedNumbers(), elapsedMs);
                } catch (LlmException e) {
                    EvalEvidence.writeAnswerError(answerFile, request.experimentId(), request.indexKey(),
                            question.id(), mode, request.llmSettings().model(), e);
                    errors++;
                    failedPairs.add(question.id() + ":" + mode.cliValue());
                    System.out.printf(Locale.ROOT, "[%s] %s: ERROR kind=%s status=%d%n",
                            question.id(), mode.cliValue(), e.kind(), e.status());
                    if (isFatal(e) && fatal == null) {
                        fatal = e;
                    }
                }
                if (fatal != null) {
                    break;
                }
            }
            if (fatal != null) {
                break;
            }
        }

        EvalEvidence.Manifest manifest = new EvalEvidence.Manifest(
                request.experimentId(),
                request.questions().datasetId(),
                request.questions().synthetic(),
                request.questionsFileDisplay(),
                request.retriever().indexId(),
                request.indexKey(),
                EvalEvidence.displayPath(request.retriever().indexDir()),
                request.retriever().meta().strategy(),
                request.retriever().meta().chunks(),
                request.retriever().meta().embedder(),
                request.retriever().meta().dim(),
                request.retrieval().topK(),
                request.retrieval().candidatePool(),
                request.retrieval().rrfK(),
                request.retrieval().bm25(),
                request.retrieval().knn(),
                request.llm() == null ? "none" : request.llm().name(),
                request.llmSettings().model(),
                request.llmSettings().temperature(),
                request.llmSettings().maxTokens(),
                request.llmSettings().contextChars(),
                request.modes().stream().map(RagMode::cliValue).toList(),
                request.retrievalOnly(),
                request.questions().size(),
                answersWritten,
                answersReused,
                errors);
        EvalEvidence.writeManifest(request.outDir().resolve("experiment.json"), manifest,
                Instant.now().toString());

        Outcome outcome = new Outcome(manifest, retrieval, retrievalWritten, retrievalReused,
                answersWritten, answersReused, errors, failedPairs);
        System.out.printf(Locale.ROOT,
                "eval: dataset=%s questions=%d index=%s top_k=%d retrieval_written=%d "
                        + "retrieval_reused=%d answers_written=%d answers_reused=%d errors=%d%n",
                manifest.datasetId(), manifest.questions(), manifest.indexId(), manifest.topK(),
                retrievalWritten, retrievalReused, answersWritten, answersReused, errors);
        RetrievalMetrics.Aggregate aggregate = outcome.aggregate();
        System.out.printf(Locale.ROOT,
                "retrieval: hit@1=%s hit@3=%s hit@5=%s coverage@1=%s coverage@3=%s coverage@5=%s mrr=%s%n",
                aggregate.hitAt1Text(), aggregate.hitAt3Text(), aggregate.hitAt5Text(),
                aggregate.coverageAt1Text(), aggregate.coverageAt3Text(), aggregate.coverageAt5Text(),
                aggregate.mrrText());
        if (fatal != null) {
            throw fatal;
        }
        return outcome;
    }

    private static boolean isFatal(LlmException error) {
        if (error.kind() == LlmException.Kind.CONFIG) {
            return true;
        }
        int status = error.status();
        return status == 401 || status == 403 || status == 404;
    }

    static String answerFileName(String questionId, RagMode mode) {
        return questionId + "-" + mode.cliValue() + ".json";
    }

    private static String yesNo(boolean value) {
        return value ? "yes" : "no";
    }

    /** Retriever с кэшем одного последнего запроса: retrieval выполняется один раз. */
    private static final class CachingRetriever implements Retriever {

        private final HybridRetriever delegate;
        private String cachedQuery;
        private int cachedTopK;
        private List<SearchHit> cachedHits = List.of();

        private CachingRetriever(HybridRetriever delegate) {
            this.delegate = delegate;
        }

        private void seed(String query, int topK, List<SearchHit> hits) {
            this.cachedQuery = query;
            this.cachedTopK = topK;
            this.cachedHits = List.copyOf(hits);
        }

        @Override
        public List<SearchHit> retrieve(String query, int topK) throws RetrievalException {
            if (Objects.equals(cachedQuery, query) && cachedTopK == topK) {
                return cachedHits;
            }
            List<SearchHit> hits = delegate.retrieve(query, topK);
            seed(query, topK, hits);
            return hits;
        }

        @Override
        public String indexId() {
            return delegate.indexId();
        }

        @Override
        public void close() {
            // Owner is ExperimentRunner's caller.
        }
    }
}
