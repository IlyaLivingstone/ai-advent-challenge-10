package com.ilyalivingstone.aiadvent.day21.corpus;

import com.ilyalivingstone.aiadvent.day21.corpus.CorpusConfig.NormalizationConfig;
import org.apache.pdfbox.Loader;
import org.apache.pdfbox.pdmodel.PDDocument;
import org.apache.pdfbox.text.PDFTextStripper;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;

/**
 * Извлечение текста PDF через Apache PDFBox с зафиксированной версией
 * (см. {@code pom.xml}). PDFBox может давать другой extracted-текст, чем
 * pypdf, поэтому SHA-256 извлечённого Markdown фиксируется в manifest честно,
 * а raw PDF проверяется по pinned SHA-256.
 */
public final class PdfTextExtractor {

    private PdfTextExtractor() {
    }

    /** Текст каждой страницы в порядке документа (1-based страницы PDFBox). */
    public static List<String> extractPages(Path pdf) throws IOException {
        byte[] bytes = Files.readAllBytes(pdf);
        return extractPages(bytes);
    }

    public static List<String> extractPages(byte[] pdf) throws IOException {
        try (PDDocument document = Loader.loadPDF(pdf)) {
            int pages = document.getNumberOfPages();
            if (pages <= 0) {
                return List.of();
            }
            List<String> result = new ArrayList<>(pages);
            PDFTextStripper stripper = new PDFTextStripper();
            for (int page = 1; page <= pages; page++) {
                stripper.setStartPage(page);
                stripper.setEndPage(page);
                result.add(stripper.getText(document));
            }
            return List.copyOf(result);
        }
    }

    /** PDF → Markdown с маркерами страниц {@code <!-- page: N -->}. */
    public static String toMarkdown(List<String> pages, NormalizationConfig normalization) {
        List<String> parts = new ArrayList<>(pages.size());
        for (int i = 0; i < pages.size(); i++) {
            String body = stripNewlines(TextNormalizer.normalizeProse(pages.get(i), normalization));
            int number = i + 1;
            parts.add(body.isEmpty() ? "<!-- page: " + number + " -->"
                    : "<!-- page: " + number + " -->\n" + body);
        }
        return String.join("\n\n", parts) + "\n";
    }

    private static String stripNewlines(String text) {
        return text.replaceAll("^\\n+|\\n+$", "");
    }
}
