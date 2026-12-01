package com.ilyalivingstone.aiadvent.day22.report;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Objects;

/**
 * Рендерит компактные карточки ответов для терминала и {@code review.md}.
 *
 * <p>Формат стабилен и содержит ровно семь полей на вопрос: вопрос,
 * ожидание, фактический документ, ответ без RAG, ответ с RAG, оценка и
 * попадание нужного чанка в top-k. Числа ИТОГО берутся из
 * {@link ReviewData.Summary}, ничего не хардкодится.</p>
 *
 * <p>{@code review.md} — локальный файл с полными приватными ответами:
 * он пишется только рядом с evidence и должен быть git-ignored. Renderer не
 * вызывает LLM и не меняет answers/rubric/questions.</p>
 */
public final class QuestionCardsRenderer {

    /** Default при {@code report --out reports}: {@code reports/review.md}. */
    public static final String DEFAULT_CARDS_OUT = "reports/review.md";

    private static final String QUESTION = "ВОПРОС: ";
    private static final String EXPECTED = "ОЖИДАНИЕ: ";
    private static final String DOCUMENT = "В КАКОМ ДОКУМЕНТЕ ФАКТИЧЕСКИ: ";
    private static final String NO_RAG = "ОТВЕТ БЕЗ RAG: ";
    private static final String RAG = "ОТВЕТ С RAG: ";
    private static final String ASSESSMENT = "ОЦЕНКА (верно/неверно): ";
    private static final String HIT = "ПОПАЛ НУЖНЫЙ ЧАНК В ВЫДАЧУ (да/нет): ";
    private static final String TOTAL = "ИТОГО:";

    private QuestionCardsRenderer() {
    }

    /** Полный текст карточек и ИТОГО без завершающего перевода строки. */
    public static String render(ReviewData.Review review) {
        Objects.requireNonNull(review, "review");
        StringBuilder text = new StringBuilder();
        for (ReviewData.Card card : review.cards()) {
            text.append(QUESTION).append(value(card.question())).append('\n');
            text.append(EXPECTED).append(value(card.expectedAnswer())).append('\n');
            text.append(DOCUMENT).append(document(card)).append('\n');
            text.append(NO_RAG).append(value(card.noRagAnswer())).append('\n');
            text.append(RAG).append(value(card.ragAnswer())).append('\n');
            text.append(ASSESSMENT)
                    .append("RAG — ").append(verdict(card.ragCorrect()))
                    .append("; без RAG — ").append(verdict(card.noRagCorrect())).append('\n');
            text.append(HIT).append(card.requiredChunkInTopK() ? "да" : "нет").append('\n');
            text.append('\n');
        }
        ReviewData.Summary summary = review.summary();
        text.append(TOTAL).append('\n');
        text.append("    ВОПРОСОВ: ").append(summary.questions()).append('\n');
        text.append("    ОТВЕТИЛ ВЕРНО С RAG: ")
                .append(summary.ragCorrect()).append('/').append(summary.questions()).append('\n');
        text.append("    ОТВЕТИЛ ВЕРНО БЕЗ RAG: ")
                .append(summary.noRagCorrect()).append('/').append(summary.questions()).append('\n');
        // Два поля-синонима сохраняют разные подписи задания; оба считают RAG retrieval_miss.
        text.append("    НЕ НАШЁЛСЯ ЧАНК: ").append(summary.retrievalMiss()).append('\n');
        text.append("    НЕ НАШЛИ НУЖНЫЙ КУСОК: ").append(summary.retrievalMiss()).append('\n');
        text.append("    НАШЛИ, НО ОТВЕТИЛИ НЕ ВЕРНО: ").append(summary.generationMiss());
        return text.toString();
    }

    /** {@code --out}/review.md; при дефолтном {@code --out reports} это и есть {@code reports/review.md}. */
    public static Path defaultCardsOut(Path outDir) {
        Objects.requireNonNull(outDir, "outDir");
        return outDir.resolve("review.md");
    }

    /**
     * Пишет review.md: создаёт родительские каталоги и отказывается писать в
     * существующий каталог. Содержимое намеренно не проходит {@code assertSafe}:
     * это локальный приватный файл, а не коммитируемый отчёт.
     */
    public static void write(Path file, String text) throws IOException {
        Objects.requireNonNull(file, "file");
        Objects.requireNonNull(text, "text");
        if (Files.isDirectory(file)) {
            throw new IOException("--cards-out указывает на каталог: " + file);
        }
        Path parent = file.toAbsolutePath().normalize().getParent();
        if (parent != null) {
            Files.createDirectories(parent);
        }
        Files.writeString(file, text.endsWith("\n") ? text : text + "\n", StandardCharsets.UTF_8);
    }

    private static String document(ReviewData.Card card) {
        String documents = String.join(", ", card.answerDocuments());
        return documents + " (" + card.locator() + ")";
    }

    private static String verdict(boolean correct) {
        return correct ? "верно" : "неверно";
    }

    private static String value(String text) {
        String stripped = text == null ? "" : text.strip();
        return stripped.isEmpty() ? "—" : stripped;
    }
}
