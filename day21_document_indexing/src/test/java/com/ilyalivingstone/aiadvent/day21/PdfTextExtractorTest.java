package com.ilyalivingstone.aiadvent.day21;

import com.ilyalivingstone.aiadvent.day21.corpus.CorpusConfig.NormalizationConfig;
import com.ilyalivingstone.aiadvent.day21.corpus.PdfTextExtractor;
import com.ilyalivingstone.aiadvent.day21.corpus.TextNormalizer;
import org.junit.jupiter.api.Test;

import java.nio.file.Path;
import java.util.List;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

class PdfTextExtractorTest {

    private static final Path PDF = Path.of("testdata", "synthetic", "pdf", "synthetic-sample.pdf");

    @Test
    void extractsBothSyntheticPages() throws Exception {
        List<String> pages = PdfTextExtractor.extractPages(PDF);
        assertEquals(2, pages.size());
        assertTrue(pages.get(0).toLowerCase().contains("page one"), pages.get(0));
        assertTrue(pages.get(1).toLowerCase().contains("page two"), pages.get(1));
    }

    @Test
    void markdownHasPageMarkersAndNormalizedText() {
        List<String> pages = List.of("page one\n", "page two\n");
        String markdown = PdfTextExtractor.toMarkdown(pages, NormalizationConfig.defaults());
        assertTrue(markdown.contains("<!-- page: 1 -->"));
        assertTrue(markdown.contains("<!-- page: 2 -->"));
        assertTrue(markdown.endsWith("\n"));
        assertEquals(19, TextNormalizer.contentChars(markdown));
    }
}
