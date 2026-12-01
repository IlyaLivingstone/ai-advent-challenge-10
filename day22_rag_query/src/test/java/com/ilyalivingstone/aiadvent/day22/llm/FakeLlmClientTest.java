package com.ilyalivingstone.aiadvent.day22.llm;

import com.ilyalivingstone.aiadvent.day22.retrieval.SearchHit;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.HexFormat;
import java.util.List;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

class FakeLlmClientTest {

    private static final Path FIXTURE = Path.of("testdata/synthetic/llm/responses.jsonl");

    @Test
    void loadsTheSyntheticFixtureAndAnswersById() throws Exception {
        FakeLlmClient client = new FakeLlmClient(FIXTURE);

        LlmResponse rag = client.complete(request("s01", "How long is evidence kept?", RagMode.RAG));
        LlmResponse noRag = client.complete(request("s01", "How long is evidence kept?", RagMode.NO_RAG));

        assertEquals(6, client.size());
        assertTrue(rag.text().contains("14"));
        assertEquals(List.of(1), rag.citedNumbers());
        assertEquals("stop", rag.finishReason());
        assertEquals("Не знаю.", noRag.text());
        assertTrue(noRag.citedNumbers().isEmpty());
        assertEquals(0L, rag.latencyMs());
        assertEquals("fake", client.name());
    }

    @Test
    void keepsEmptyAnswersAndLengthFinishReason() throws Exception {
        FakeLlmClient client = new FakeLlmClient(FIXTURE);

        LlmResponse response = client.complete(request("s03", "How many concurrent questions?", RagMode.RAG));

        assertEquals("", response.text());
        assertFalse(response.hasAnswer());
        assertEquals("length", response.finishReason());
        assertTrue(response.citedNumbers().isEmpty());
    }

    @Test
    void missingEntryFailsWithoutSubstitutingAnAnswer() {
        FakeLlmClient client;
        try {
            client = new FakeLlmClient(FIXTURE);
        } catch (IOException e) {
            throw new AssertionError(e);
        }
        LlmRequest request = request("q99", "private question text", RagMode.RAG);

        LlmException error = assertThrows(LlmException.class, () -> client.complete(request));

        assertEquals(LlmException.Kind.RESPONSE, error.kind());
        assertTrue(error.getMessage().contains("q99"));
        assertFalse(error.getMessage().contains("private question text"));
    }

    @Test
    void adHocQuestionIsLookedUpBySha256(@TempDir Path tempDir) throws Exception {
        String question = "Сколько дней хранится evidence?";
        String sha = sha256(question);
        Path responses = tempDir.resolve("responses.jsonl");
        Files.writeString(responses, """
                {"question_sha256":"%s","mode":"rag","answer":"14 дней [1].","citations":[],"finish_reason":"stop"}
                """.formatted(sha), StandardCharsets.UTF_8);
        FakeLlmClient client = new FakeLlmClient(responses);

        LlmResponse response = client.complete(request(null, question, RagMode.RAG));

        assertEquals("14 дней [1].", response.text());
        assertEquals(List.of(1), response.citedNumbers(), "citations are parsed when the fixture omits them");
    }

    @Test
    void unknownAdHocQuestionFailsSafely() throws Exception {
        FakeLlmClient client = new FakeLlmClient(FIXTURE);

        LlmException error = assertThrows(LlmException.class,
                () -> client.complete(request(null, "private question text", RagMode.RAG)));

        assertEquals(LlmException.Kind.RESPONSE, error.kind());
        assertTrue(error.getMessage().contains("question_sha256="));
        assertFalse(error.getMessage().contains("private question text"));
    }

    @Test
    void duplicateAndMalformedFixturesAreRejected(@TempDir Path tempDir) throws Exception {
        Path duplicate = tempDir.resolve("duplicate.jsonl");
        Files.writeString(duplicate, """
                {"question_id":"s01","mode":"rag","answer":"one [1]"}
                {"question_id":"s01","mode":"rag","answer":"two [1]"}
                """, StandardCharsets.UTF_8);
        Path badMode = tempDir.resolve("bad-mode.jsonl");
        Files.writeString(badMode, """
                {"question_id":"s01","mode":"both","answer":"x"}
                """, StandardCharsets.UTF_8);
        Path badAnswer = tempDir.resolve("bad-answer.jsonl");
        Files.writeString(badAnswer, """
                {"question_id":"s01","mode":"rag"}
                """, StandardCharsets.UTF_8);

        assertThrows(IOException.class, () -> new FakeLlmClient(duplicate));
        assertThrows(IOException.class, () -> new FakeLlmClient(badMode));
        assertThrows(IOException.class, () -> new FakeLlmClient(badAnswer));
    }

    private static LlmRequest request(String questionId, String question, RagMode mode) {
        SearchHit hit = TestHits.hit("0000000000000002", "docs/fixture-guide.md", "Retention", 5, 7,
                "The fixture corpus keeps raw evidence for 14 days.");
        Prompt prompt = PromptBuilder.build(mode, question, mode == RagMode.RAG ? List.of(hit) : List.of());
        return new LlmRequest(mode, questionId, question, "deepseek-chat",
                prompt.system(), prompt.user(), 0.0, 1024, prompt.sha256());
    }

    private static String sha256(String value) throws NoSuchAlgorithmException {
        MessageDigest digest = MessageDigest.getInstance("SHA-256");
        return HexFormat.of().formatHex(digest.digest(value.getBytes(StandardCharsets.UTF_8)));
    }
}
