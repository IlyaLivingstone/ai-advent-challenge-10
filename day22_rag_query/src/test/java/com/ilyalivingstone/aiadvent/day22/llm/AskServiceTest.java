package com.ilyalivingstone.aiadvent.day22.llm;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.ilyalivingstone.aiadvent.day22.retrieval.RetrievalException;
import com.ilyalivingstone.aiadvent.day22.retrieval.Retriever;
import com.ilyalivingstone.aiadvent.day22.retrieval.SearchHit;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

class AskServiceTest {

    private static final ObjectMapper MAPPER = new ObjectMapper();
    private static final String QUESTION = "Сколько дней хранится raw evidence?";
    private static final SearchHit HIT = TestHits.hit("0000000000000002", "docs/fixture-guide.md",
            "Retention", 5, 7, "The fixture corpus keeps raw evidence for 14 days.");
    private static final SearchHit SECOND = TestHits.hit("0000000000000003", "docs/fixture-limits.md",
            "Limits", 9, 11, "The fixture supports at most 3 concurrent questions.");

    @Test
    void ragModeRetrievesOnceAndBuildsARagPrompt() throws Exception {
        StubRetriever retriever = new StubRetriever(List.of(HIT, SECOND));
        StubLlm llm = new StubLlm(response("14 days [1]."));
        AskService service = new AskService(retriever, llm, LlmSettings.defaults());

        AskResult result = service.ask(QUESTION, "q01", RagMode.RAG, 5);

        assertEquals(1, retriever.calls);
        assertEquals(QUESTION, retriever.lastQuery);
        assertEquals(5, retriever.lastTopK);
        assertEquals(1, llm.calls);
        assertEquals(RagMode.RAG, llm.lastRequest.mode());
        assertEquals(PromptBuilder.SYSTEM_RAG, llm.lastRequest.systemPrompt());
        assertTrue(llm.lastRequest.userPrompt().contains("chunk_id=0000000000000002"));
        assertTrue(llm.lastRequest.userPrompt().contains(HIT.text()));
        assertEquals("q01", result.questionId());
        assertEquals("s1", result.indexId());
        assertEquals(List.of(HIT, SECOND), result.hits());
        assertEquals("fake", result.llmName());
        assertEquals(1, result.response().citedNumbers().size());
    }

    @Test
    void noRagModeNeverCallsRetrievalAndSendsOnlyTheQuestion() throws Exception {
        StubRetriever retriever = new StubRetriever(List.of(HIT));
        StubLlm llm = new StubLlm(new LlmResponse("Не знаю.", List.of(), "fake", 0L, null, null, "stop"));
        AskService service = new AskService(retriever, llm, LlmSettings.defaults());

        AskResult result = service.ask(QUESTION, null, RagMode.NO_RAG, 5);

        assertEquals(0, retriever.calls, "NO_RAG must not spend retrieval");
        assertEquals(0, result.hits().size());
        assertEquals(RagMode.NO_RAG, llm.lastRequest.mode());
        assertEquals(PromptBuilder.SYSTEM_NO_RAG, llm.lastRequest.systemPrompt());
        assertEquals(QUESTION, llm.lastRequest.userPrompt());
        assertFalse(llm.lastRequest.userPrompt().contains("[1]"));
        assertEquals("s1", result.indexId());
    }

    @Test
    void contextLimitIsAppliedWhenAssemblingTheRagPrompt() throws Exception {
        StubRetriever retriever = new StubRetriever(List.of(HIT, SECOND));
        StubLlm llm = new StubLlm(response("ok [1]"));
        int limit = 140;
        AskService service = new AskService(retriever, llm,
                LlmSettings.defaults().withContextChars(limit));

        AskResult result = service.ask(QUESTION, null, RagMode.RAG, 5);

        assertTrue(llm.lastRequest.userPrompt().contains(HIT.text()));
        assertFalse(llm.lastRequest.userPrompt().contains(SECOND.text()),
                "second block does not fit the configured context budget");
        assertEquals(2, result.hits().size(), "retrieval still returns top-k; prompt only trims context");
    }

    @Test
    void retrievalFailureIsPropagatedAndTheModelIsNotCalled() {
        StubRetriever retriever = new StubRetriever(List.of());
        retriever.failure = new RetrievalException(RetrievalException.Kind.INDEX, "broken index");
        StubLlm llm = new StubLlm(response("never"));
        AskService service = new AskService(retriever, llm, LlmSettings.defaults());

        RetrievalException error = assertThrows(RetrievalException.class,
                () -> service.ask(QUESTION, null, RagMode.RAG, 5));

        assertEquals(RetrievalException.Kind.INDEX, error.kind());
        assertEquals(0, llm.calls);
    }

    @Test
    void topKAndBlankQuestionAreValidated() {
        AskService service = new AskService(new StubRetriever(List.of(HIT)), new StubLlm(response("x")),
                LlmSettings.defaults());

        assertThrows(IllegalArgumentException.class,
                () -> service.ask(QUESTION, null, RagMode.RAG, 0));
        assertThrows(IllegalArgumentException.class,
                () -> service.ask(QUESTION, null, RagMode.RAG, 21));
        assertThrows(IllegalArgumentException.class,
                () -> service.ask("  ", null, RagMode.NO_RAG, 5));
    }

    @Test
    void evidenceContainsPromptsUsageRetrievedIdsAndNoSecret(@TempDir Path tempDir) throws Exception {
        LlmSettings settings = LlmSettings.defaults().withApiKey("sk-evidence-secret");
        StubRetriever retriever = new StubRetriever(List.of(HIT, SECOND));
        StubLlm llm = new StubLlm(response("14 days [1]."));
        AskService service = new AskService(retriever, llm, settings);
        AskResult result = service.ask(QUESTION, "q01", RagMode.RAG, 5);
        Path out = tempDir.resolve("ask-q01-rag.json");

        AskEvidence.write(out, result, settings);

        JsonNode evidence = MAPPER.readTree(Files.readString(out, StandardCharsets.UTF_8));
        assertEquals(1, evidence.path("schema_version").asInt());
        assertEquals("ask", evidence.path("command").asText());
        assertEquals("q01", evidence.path("question_id").asText());
        assertEquals("rag", evidence.path("mode").asText());
        assertEquals("s1", evidence.path("index").asText());
        assertEquals(5, evidence.path("top_k").asInt());
        assertEquals("deepseek-chat", evidence.path("model").asText());
        assertEquals(result.prompt().sha256(), evidence.path("prompt_sha256").asText());
        assertEquals(result.prompt().system(), evidence.path("system_prompt").asText());
        assertEquals(result.prompt().user(), evidence.path("user_prompt").asText());
        assertEquals(2, evidence.path("retrieved_ids").size());
        assertEquals(HIT.chunkId(), evidence.path("retrieved_ids").get(0).asText());
        assertFalse(evidence.path("retrieved").get(0).has("text"),
                "retrieved metadata must not duplicate the private chunk text");
        assertEquals("14 days [1].", evidence.path("answer").asText());
        assertEquals(1, evidence.path("citations").get(0).asInt());
        assertEquals(21, evidence.path("usage").path("prompt_tokens").asInt());
        assertEquals(7, evidence.path("usage").path("completion_tokens").asInt());
        assertEquals("stop", evidence.path("finish_reason").asText());
        assertEquals(0.0, evidence.path("temperature").asDouble());
        assertEquals(1024, evidence.path("max_tokens").asInt());
        assertEquals(6000, evidence.path("context_chars").asInt());

        String raw = Files.readString(out, StandardCharsets.UTF_8);
        assertFalse(raw.contains("sk-evidence-secret"));
        assertFalse(raw.contains("Authorization"));
    }

    @Test
    void errorEvidenceIsSafeAndContainsNoPromptOrAnswer(@TempDir Path tempDir) throws Exception {
        Path out = tempDir.resolve("ask-error.json");
        LlmException error = new LlmException(LlmException.Kind.HTTP, 500, "rid-500", "LLM HTTP 500 (server error)");

        AskEvidence.writeError(out, "q01", RagMode.RAG, "deepseek-chat", error);

        JsonNode evidence = MAPPER.readTree(Files.readString(out, StandardCharsets.UTF_8));
        assertEquals("ask", evidence.path("command").asText());
        assertEquals("HTTP", evidence.path("error").path("kind").asText());
        assertEquals(500, evidence.path("error").path("status").asInt());
        assertEquals("rid-500", evidence.path("error").path("request_id").asText());
        assertFalse(evidence.has("user_prompt"));
        assertFalse(evidence.has("answer"));
    }

    @Test
    void resultAndRequestDiagnosticsDoNotExposePrivateText() throws Exception {
        StubRetriever retriever = new StubRetriever(List.of(HIT));
        StubLlm llm = new StubLlm(response("private model answer [1]"));
        AskService service = new AskService(retriever, llm, LlmSettings.defaults());

        AskResult result = service.ask(QUESTION, "q01", RagMode.RAG, 5);

        assertFalse(result.toString().contains(HIT.text()));
        assertFalse(result.toString().contains("private model answer"));
        assertFalse(llm.lastRequest.toString().contains(HIT.text()));
        assertFalse(result.prompt().toString().contains(HIT.text()));
        assertFalse(result.response().toString().contains("private model answer"));
    }

    private static LlmResponse response(String text) {
        return new LlmResponse(text, Citations.extract(text), "fake", 0L, 21, 7, "stop");
    }

    private static final class StubRetriever implements Retriever {
        private final List<SearchHit> hits;
        private RetrievalException failure;
        private int calls;
        private String lastQuery;
        private int lastTopK;

        private StubRetriever(List<SearchHit> hits) {
            this.hits = hits;
        }

        @Override
        public List<SearchHit> retrieve(String query, int topK) throws RetrievalException {
            calls++;
            lastQuery = query;
            lastTopK = topK;
            if (failure != null) {
                throw failure;
            }
            return hits;
        }

        @Override
        public String indexId() {
            return "s1";
        }
    }

    private static final class StubLlm implements LlmClient {
        private final LlmResponse response;
        private LlmRequest lastRequest;
        private int calls;

        private StubLlm(LlmResponse response) {
            this.response = response;
        }

        @Override
        public LlmResponse complete(LlmRequest request) {
            calls++;
            lastRequest = request;
            return response;
        }

        @Override
        public String name() {
            return "fake";
        }
    }
}
