package com.ilyalivingstone.aiadvent.day22.llm;

import org.junit.jupiter.api.Test;

import java.util.List;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

class CitationsTest {

    @Test
    void extractsCitationsInOrderOfFirstAppearanceWithoutDuplicates() {
        List<Integer> citations = Citations.extract("Сначала [2], потом [1], снова [2] и ещё [10].");

        assertEquals(List.of(2, 1, 10), citations);
    }

    @Test
    void ignoresPlainNumbersAndMalformedBrackets() {
        assertEquals(List.of(), Citations.extract("top-5 chunks, [abc], [], [ 1 ]"));
        assertEquals(List.of(1), Citations.extract("[1]"));
        assertEquals(List.of(), Citations.extract("Диапазон [35, 45] и список [1, 3]."));
    }

    @Test
    void nullOrEmptyTextHasNoCitations() {
        assertEquals(List.of(), Citations.extract(null));
        assertEquals(List.of(), Citations.extract(""));
    }

    @Test
    void q07LikeAnswerIgnoresJavaArrayIndexesAndKeepsRealProseCitations() {
        String answer = """
                Значения разбираются так [1], а тип — так [3].

                ```java
                String[] nameParts = value.split("\\\\.");
                if (nameParts[0].isEmpty()) {
                    nameParts[2] = nameParts[1];
                }
                // even [0] and [4] inside fenced code are not citations
                ```

                Индексы nameParts[0], nameParts[2], matrix[0][1] и list.get(0)[1]
                не являются ссылками. Inline-код `nameParts[0]` и `[0]` тоже не citation.
                Настоящая невалидная ссылка [0] и ещё [7].
                """;

        List<Integer> citations = Citations.extract(answer);

        assertEquals(List.of(1, 3, 0, 7), citations,
                "prose [1] and [3] stay; array indexes and fenced code are ignored; real [0]/[7] are not hidden");
        assertTrue(Citations.allValid(List.of(1, 3), 5));
        assertFalse(Citations.allValid(citations, 5), "prose [0] and out-of-range [7] must be rejected");
        assertTrue(Citations.anyValid(citations, 5));
    }

    @Test
    void q07RealCitationsAreOneAndThreeWhenCodeOnlyAddsIndexes() {
        String answer = """
                Файл разбирается через [1], а для проверки используется [3].

                В коде: `nameParts[0]`, `nameParts[2]`, `nameParts[3]`.
                """;

        assertEquals(List.of(1, 3), Citations.extract(answer));
    }

    @Test
    void arrayAndExpressionIndexesOutsideCodeAreNotCitations() {
        String answer = "nameParts[0] arr[2] matrix[0][1] list.get(0)[1] getValue()[1] xs[10]";

        assertEquals(List.of(), Citations.extract(answer));
    }

    @Test
    void adjacentProseCitationsAreNotConfusedWithIndexChains() {
        assertEquals(List.of(1, 4), Citations.extract("[1][4]."));
        assertEquals(List.of(1, 4), Citations.extract("Ответ [1][4]."));
        assertEquals(List.of(1), Citations.extract("(см.)[1]"));
        assertEquals(List.of(), Citations.extract("matrix[0][1]"));
        assertEquals(List.of(), Citations.extract("nameParts[0][1]"));
    }

    @Test
    void fencedCodeBlocksWithBackticksOrTildesAreIgnored() {
        String backtickFence = """
                До [1].
                ```java
                int a = xs[2]; // [3]
                ```
                После [4].
                """;
        String tildeFence = """
                До [1].
                ~~~text
                xs[2] [3]
                ~~~
                После [4].
                """;

        assertEquals(List.of(1, 4), Citations.extract(backtickFence));
        assertEquals(List.of(1, 4), Citations.extract(tildeFence));
    }

    @Test
    void inlineCodeSpansAreIgnoredIncludingMultipleBackticks() {
        assertEquals(List.of(3), Citations.extract("Код `xs[0]` и ``[2]``, но prose [3]."));
        assertEquals(List.of(4), Citations.extract("Код `` ` [2] `` и prose [4]."));
    }

    @Test
    void escapedBracketsAreNotCitations() {
        assertEquals(List.of(2), Citations.extract("literal \\[1] and real [2]"));
        assertEquals(List.of(), Citations.extract("\\[0]"));
    }

    @Test
    void proseInvalidCitationsAreNotHidden() {
        List<Integer> citations = Citations.extract("Ссылка [0] и ещё [99].");

        assertEquals(List.of(0, 99), citations);
        assertFalse(Citations.allValid(citations, 5));
        assertTrue(Citations.anyValid(List.of(99, 2), 5));
        assertFalse(Citations.anyValid(citations, 5));
    }

    @Test
    void multiDigitCitationsAndDeterminismAreSupported() {
        String answer = "Источник [10], затем [2] и снова [10].";

        assertEquals(List.of(10, 2), Citations.extract(answer));
        assertEquals(Citations.extract(answer), Citations.extract(answer));
        assertTrue(Citations.allValid(Citations.extract(answer), 10));
        assertFalse(Citations.allValid(Citations.extract(answer), 9));
    }

    @Test
    void rangeValidityIsCheckedAgainstSuppliedSources() {
        assertTrue(Citations.allValid(List.of(1, 3), 3));
        assertTrue(Citations.allValid(List.of(), 0));
        assertFalse(Citations.allValid(List.of(0), 3));
        assertFalse(Citations.allValid(List.of(4), 3));
        assertFalse(Citations.allValid(List.of(1, 4), 3));
        assertTrue(Citations.anyValid(List.of(4, 2), 3));
        assertFalse(Citations.anyValid(List.of(0, 4), 3));
    }

    @Test
    void responseExposesValidityHelper() {
        LlmResponse valid = new LlmResponse("answer [1] [2]", List.of(1, 2), "deepseek-chat", 10L, 5, 6, "stop");
        LlmResponse invalid = new LlmResponse("answer [3]", List.of(3), "deepseek-chat", 10L, 5, 6, "stop");

        assertTrue(valid.citationsValid(2));
        assertFalse(invalid.citationsValid(2));
        assertEquals("", new LlmResponse(null, null, null, 0L, null, null, null).text());
    }
}
