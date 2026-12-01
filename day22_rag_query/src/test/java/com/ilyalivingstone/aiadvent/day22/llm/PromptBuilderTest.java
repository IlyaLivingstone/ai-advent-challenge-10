package com.ilyalivingstone.aiadvent.day22.llm;

import org.junit.jupiter.api.Test;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.HexFormat;
import java.util.List;

import static org.junit.jupiter.api.Assertions.assertAll;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

class PromptBuilderTest {

    private static final String QUESTION = "Сколько дней хранится raw evidence?";
    private static final List<com.ilyalivingstone.aiadvent.day22.retrieval.SearchHit> HITS = List.of(
            TestHits.hit("0000000000000001", "docs/fixture-guide.md", "Retention", 5, 7,
                    "The fixture corpus keeps raw evidence for 14 days."),
            TestHits.hit("0000000000000002", "docs/fixture-pipeline.md", "Stages", 1, 3,
                    "Retrieval returns the top-5 chunks."));

    @Test
    void noRagPromptContainsOnlyTheQuestionAndNeutralSystemInstruction() {
        Prompt prompt = PromptBuilder.build(RagMode.NO_RAG, QUESTION, HITS);

        assertEquals(QUESTION, prompt.user());
        assertEquals(PromptBuilder.SYSTEM_NO_RAG, prompt.system());
        assertFalse(prompt.user().contains("file="), "no context blocks in NO_RAG");
        assertFalse(prompt.user().contains(HITS.get(0).text()), "hit text must not leak into NO_RAG");
        assertTrue(prompt.system().toLowerCase().contains("не выдумывай"));
        assertFalse(prompt.system().contains("Контекст"), "NO_RAG system prompt must not reference context");
    }

    @Test
    void ragPromptContainsNumberedBlocksWithRelativeMetadata() {
        Prompt prompt = PromptBuilder.build(RagMode.RAG, QUESTION, HITS);

        assertEquals(PromptBuilder.SYSTEM_RAG, prompt.system());
        assertTrue(prompt.system().contains("[n]"));
        assertTrue(prompt.user().contains(
                "[1] file=docs/fixture-guide.md section=Retention chunk_id=0000000000000001 lines=5-7"));
        assertTrue(prompt.user().contains(
                "[2] file=docs/fixture-pipeline.md section=Stages chunk_id=0000000000000002 lines=1-3"));
        assertTrue(prompt.user().contains(HITS.get(0).text()));
        assertTrue(prompt.user().contains(HITS.get(1).text()));
        assertTrue(prompt.user().indexOf("[1]") < prompt.user().indexOf("[2]"), "retrieval order is preserved");
        assertFalse(prompt.user().contains("/Users/"), "absolute paths must not be rendered");
    }

    @Test
    void bothModesProduceDifferentPromptsForTheSameQuestion() {
        Prompt rag = PromptBuilder.build(RagMode.RAG, QUESTION, HITS);
        Prompt noRag = PromptBuilder.build(RagMode.NO_RAG, QUESTION, HITS);

        assertNotEquals(rag.system(), noRag.system());
        assertNotEquals(rag.user(), noRag.user());
        assertNotEquals(rag.sha256(), noRag.sha256());
    }

    @Test
    void goldDataNeverEntersThePrompt() {
        Prompt prompt = PromptBuilder.build(RagMode.RAG, QUESTION, HITS);

        assertAll(
                () -> assertFalse(prompt.user().contains("expected_answer")),
                () -> assertFalse(prompt.user().contains("required_facts")),
                () -> assertFalse(prompt.user().contains("required_chunk_ids")),
                () -> assertFalse(prompt.user().contains("locator")),
                () -> assertFalse(prompt.user().contains("rubric")));
    }

    @Test
    void noRagIgnoresRetrievedHitsCompletely() {
        Prompt withHits = PromptBuilder.build(RagMode.NO_RAG, QUESTION, HITS);
        Prompt withoutHits = PromptBuilder.build(RagMode.NO_RAG, QUESTION, List.of());

        assertEquals(withoutHits, withHits);
    }

    @Test
    void contextLimitDropsWholeBlocksAndNeverTruncatesInsideABlock() {
        var first = TestHits.hit("0000000000000011", "docs/a.md", "A", 1, 2, "A".repeat(60));
        var second = TestHits.hit("0000000000000012", "docs/b.md", "B", 3, 4, "B".repeat(60));
        var third = TestHits.hit("0000000000000013", "docs/c.md", "C", 5, 6, "C".repeat(60));
        int firstBlockLength = renderBlockLength(first);
        int secondBlockLength = renderBlockLength(second);
        int limit = firstBlockLength + 2 + secondBlockLength;

        Prompt prompt = PromptBuilder.build(RagMode.RAG, QUESTION, List.of(first, second, third), limit);

        assertTrue(prompt.user().contains(first.text()));
        assertTrue(prompt.user().contains(second.text()));
        assertFalse(prompt.user().contains(third.text()), "block that does not fit is dropped whole");
        assertTrue(contextPart(prompt).length() <= limit);
    }

    @Test
    void firstBlockThatDoesNotFitIsAConfigurationError() {
        var hit = TestHits.hit("0000000000000011", "docs/a.md", "A", 1, 2, "A".repeat(200));

        IllegalArgumentException error = assertThrows(IllegalArgumentException.class,
                () -> PromptBuilder.build(RagMode.RAG, QUESTION, List.of(hit), 20));

        assertTrue(error.getMessage().contains("too small"));
        assertTrue(error.getMessage().contains(hit.chunkId()));
    }

    @Test
    void emptyRetrievalExplicitlySaysContextIsMissing() {
        Prompt prompt = PromptBuilder.build(RagMode.RAG, QUESTION, List.of());

        assertTrue(prompt.user().contains("(контекст не найден)"));
    }

    @Test
    void promptShaIsStableAndMatchesSystemPlusUser() throws Exception {
        Prompt first = PromptBuilder.build(RagMode.RAG, QUESTION, HITS);
        Prompt second = PromptBuilder.build(RagMode.RAG, QUESTION, HITS);

        assertEquals(first, second);
        assertEquals(sha256(first.system() + "\n\n" + first.user()), first.sha256());
    }

    @Test
    void blankQuestionAndNonPositiveLimitAreRejected() {
        assertThrows(IllegalArgumentException.class,
                () -> PromptBuilder.build(RagMode.NO_RAG, "  ", List.of()));
        assertThrows(IllegalArgumentException.class,
                () -> PromptBuilder.build(RagMode.RAG, QUESTION, HITS, 0));
    }

    private static int renderBlockLength(com.ilyalivingstone.aiadvent.day22.retrieval.SearchHit hit) {
        return ("[1] file=" + hit.file() + " section=" + hit.section()
                + " chunk_id=" + hit.chunkId() + " lines=" + hit.lines() + "\n" + hit.text()).length();
    }

    private static String contextPart(Prompt prompt) {
        String marker = "Контекст (нумерованные фрагменты):\n";
        int index = prompt.user().indexOf(marker);
        assertTrue(index >= 0);
        return prompt.user().substring(index + marker.length());
    }

    private static String sha256(String value) throws NoSuchAlgorithmException {
        MessageDigest digest = MessageDigest.getInstance("SHA-256");
        return HexFormat.of().formatHex(digest.digest(value.getBytes(StandardCharsets.UTF_8)));
    }
}
