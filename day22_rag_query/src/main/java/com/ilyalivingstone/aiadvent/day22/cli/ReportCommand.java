package com.ilyalivingstone.aiadvent.day22.cli;

import com.ilyalivingstone.aiadvent.day22.eval.EvalEvidence;
import com.ilyalivingstone.aiadvent.day22.report.QuestionCardsRenderer;
import com.ilyalivingstone.aiadvent.day22.report.ReportBuilder;
import com.ilyalivingstone.aiadvent.day22.report.ReviewData;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Set;

/**
 * Команда {@code report}: агрегаты и ручной rubric без новых LLM-вызовов.
 *
 * <p>Читает raw evidence эксперимента и {@code rubric.json}, проверяет
 * взаимоисключающие категории и пишет коммитируемые {@code results.json},
 * {@code summary.md}, {@code manual_review.md}. После агрегатов по умолчанию
 * печатает компактные карточки и ИТОГО в stdout и сохраняет их в
 * git-ignored {@code review.md} (полные ответы, только локально). Повторный
 * запуск на том же evidence детерминирован.</p>
 */
public final class ReportCommand implements Command {

    public static final String DEFAULT_OUT_DIR = "reports";

    private static final Set<String> VALUE_OPTIONS = Set.of(
            "experiment", "rubric", "out", "questions", "cards-out");
    private static final Set<String> FLAG_OPTIONS = Set.of("no-cards");

    @Override
    public Set<String> valueOptions() {
        return VALUE_OPTIONS;
    }

    @Override
    public Set<String> flagOptions() {
        return FLAG_OPTIONS;
    }

    @Override
    public int run(Args args) throws Exception {
        Path experiment = args.path("experiment");
        Path rubric = args.path("rubric", Path.of("reports", "rubric.json"));
        Path out = args.path("out", Path.of(DEFAULT_OUT_DIR));
        Path questions = null;
        if (args.get("questions") != null && !args.get("questions").isBlank()) {
            questions = args.path("questions");
        }
        boolean noCards = args.has("no-cards");
        Path cardsOut = args.get("cards-out") == null
                ? QuestionCardsRenderer.defaultCardsOut(out)
                : args.path("cards-out");
        if (!noCards) {
            rejectUnsafeCardsOut(cardsOut, experiment, questions, rubric, out);
        }

        ReportBuilder.Outputs outputs;
        try {
            outputs = ReportBuilder.build(new ReportBuilder.Inputs(experiment, questions, rubric, out));
        } catch (IllegalArgumentException e) {
            throw new CliException(ExitCodes.DATA, e.getMessage());
        }
        System.out.printf(java.util.Locale.ROOT,
                "report: questions=%d hit@5=%s coverage@5=%s mrr=%s "
                        + "factual_correct=%d strict_correct=%d prompt_evidence=%d/%d%n",
                outputs.questions(), outputs.retrieval().hitAt5Text(),
                outputs.retrieval().coverageAt5Text(), outputs.retrieval().mrrText(),
                outputs.factualCorrect(), outputs.strictCorrect(),
                outputs.promptEvidenceAt5(), outputs.questions());
        System.out.println("results: " + SearchCommand.displayPath(outputs.results()));
        System.out.println("summary: " + SearchCommand.displayPath(outputs.summary()));
        System.out.println("manual_review: " + SearchCommand.displayPath(outputs.manualReview()));
        if (noCards) {
            System.out.println("review: skipped (--no-cards)");
            return ExitCodes.SUCCESS;
        }

        ReviewData.Review review = ReviewData.load(experiment, questions, rubric);
        String cards = QuestionCardsRenderer.render(review);
        QuestionCardsRenderer.write(cardsOut, cards);
        System.out.println("review: " + SearchCommand.displayPath(cardsOut));
        System.out.println();
        System.out.println(cards);
        return ExitCodes.SUCCESS;
    }

    /**
     * Не даёт {@code --cards-out} затереть audit-входы/агрегаты и evidence:
     * review.md — новый локальный файл, а не перезапись questions/rubric/
     * results/summary/manual_review/answers/retrieval.
     */
    private static void rejectUnsafeCardsOut(Path cardsOut, Path experiment, Path questions,
                                             Path rubric, Path out) throws IOException {
        if (Files.isDirectory(cardsOut)) {
            throw new CliException(ExitCodes.DATA,
                    "--cards-out указывает на каталог: " + SearchCommand.displayPath(cardsOut));
        }
        Path questionsPath = questions;
        if (questionsPath == null) {
            questionsPath = Path.of(EvalEvidence.readManifest(experiment.resolve("experiment.json"))
                    .questionsFile());
        }
        List<Path> protectedFiles = new ArrayList<>(List.of(
                out.resolve("results.json"),
                out.resolve("summary.md"),
                out.resolve("manual_review.md"),
                experiment.resolve("experiment.json"),
                rubric,
                questionsPath));
        Path target = cardsOut.toAbsolutePath().normalize();
        for (Path file : protectedFiles) {
            if (target.equals(file.toAbsolutePath().normalize())) {
                throw new CliException(ExitCodes.DATA,
                        "--cards-out не должен перезаписывать audit-файл: "
                                + SearchCommand.displayPath(file));
            }
        }
        for (String evidenceDir : List.of("answers", "retrieval")) {
            Path dir = experiment.resolve(evidenceDir).toAbsolutePath().normalize();
            if (target.startsWith(dir)) {
                throw new CliException(ExitCodes.DATA,
                        "--cards-out не должен попадать в evidence: "
                                + SearchCommand.displayPath(experiment.resolve(evidenceDir)));
            }
        }
        Path parent = target.getParent();
        if (parent != null && Files.isRegularFile(parent)) {
            throw new CliException(ExitCodes.DATA,
                    "--cards-out: родительский путь является файлом: "
                            + SearchCommand.displayPath(cardsOut));
        }
    }

    @Override
    public String usage() {
        return """
                report — агрегаты и ручной rubric по raw evidence (без новых LLM-вызовов)

                  --experiment DIR   каталог evidence из eval (обязателен)
                  --rubric FILE      ручные вердикты (default reports/rubric.json)
                  --out DIR          куда писать results.json/summary.md/manual_review.md (default reports)
                  --questions FILE   переопределить questions.json (default: путь из experiment.json)
                  --cards-out FILE   карточки с полными ответами (default <out>/review.md)
                  --no-cards         не печатать карточки и не писать review.md

                Карточки по умолчанию печатаются в stdout; review.md git-ignored.

                Пример:
                  mvn -q exec:java -Dexec.args="report \\
                    --experiment data/raw/experiment-live-s1-k5 \\
                    --rubric reports/rubric.json --out reports --cards-out reports/review.md"
                """;
    }
}
