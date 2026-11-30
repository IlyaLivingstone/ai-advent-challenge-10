package com.ilyalivingstone.aiadvent.day21;

import com.ilyalivingstone.aiadvent.day21.corpus.CorpusConfig.NormalizationConfig;
import com.ilyalivingstone.aiadvent.day21.corpus.TextNormalizer;
import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

class TextNormalizerTest {

    @Test
    void verbatimNormalizationIsDeterministic() {
        String source = "\ufeff# Title\r\n\r\nline with spaces   \r\n\tindented\r\n\r\n\r\n";
        String first = TextNormalizer.normalizeVerbatim(source, NormalizationConfig.defaults());
        String second = TextNormalizer.normalizeVerbatim(first, NormalizationConfig.defaults());
        assertEquals(first, second);
        assertFalse(first.contains("\r"));
        assertFalse(first.contains("\ufeff"));
        assertTrue(first.startsWith("# Title"));
        assertTrue(first.endsWith("\n"));
        assertFalse(first.endsWith("\n\n"));
    }

    @Test
    void verbatimKeepsIndentationAndBlankLines() {
        String source = "class A {\n    int x = 1;\n\n    void run() {\n\t\tcall();\n    }\n}\n";
        String result = TextNormalizer.normalizeVerbatim(source, NormalizationConfig.defaults());
        assertTrue(result.contains("    int x = 1;"));
        assertTrue(result.contains("\t\tcall();"));
        assertTrue(result.contains("\n\n    void run()"));
    }

    @Test
    void proseCollapsesSpacesNbspAndInvisible() {
        String source = "word\u00a0\u00a0with    spaces\u200b and\u00ad soft hyphen\n";
        String result = TextNormalizer.normalizeProse(source, NormalizationConfig.defaults());
        assertEquals("word with spaces and soft hyphen\n", result);
        assertEquals(result, TextNormalizer.normalizeProse(result, NormalizationConfig.defaults()));
    }

    @Test
    void proseDehyphenatesLineBreaks() {
        assertEquals("information retrieval\n", TextNormalizer.normalizeProse(
                "informa-\ntion retrieval\n", NormalizationConfig.defaults()));
    }

    @Test
    void proseKeepsRealHyphen() {
        String result = TextNormalizer.normalizeProse("well-known\napproach\n",
                NormalizationConfig.defaults());
        assertTrue(result.contains("well-known"));
        assertTrue(result.contains("approach"));
    }

    @Test
    void proseCapsBlankLines() {
        assertEquals("one\n\ntwo\n", TextNormalizer.normalizeProse("one\n\n\n\n\ntwo\n",
                new NormalizationConfig("NFC", "LF", true, 1)));
    }

    @Test
    void unicodeIsNfcAndCodePointCounted() {
        String decomposed = "и\u0306"; // и + combining breve
        String normalized = TextNormalizer.normalizeVerbatim(decomposed, NormalizationConfig.defaults());
        assertEquals("\u0439\n", normalized);
        String emoji = "😀";
        String text = "# T\n" + emoji + "\n";
        assertEquals(6, TextNormalizer.contentChars(text));
    }

    @Test
    void contentCharsIgnoresPageMarkers() {
        String text = "<!-- page: 1 -->\nalpha\n\n<!-- page: 2 -->\nbeta\n";
        assertEquals(12, TextNormalizer.contentChars(text));
        assertTrue(TextNormalizer.contentChars(text) < text.length());
    }
}
