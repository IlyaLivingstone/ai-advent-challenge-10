package com.ilyalivingstone.aiadvent.day22.cli;

import com.ilyalivingstone.aiadvent.day22.eval.QuestionSet;
import com.ilyalivingstone.aiadvent.day22.eval.QuestionValidator;

import java.nio.file.Path;
import java.util.Set;

/**
 * Команда {@code validate-questions}: схема набора, число вопросов и gold по
 * локальному {@code chunks.jsonl}.
 *
 * <p>Не требует модели, сети, индекса или ключа. Аналог
 * {@code tools/validate_questions.sh}, но с проверками на Java; полезна в CI и
 * для {@code run.sh}.</p>
 */
public final class ValidateQuestionsCommand implements Command {

    private static final Set<String> VALUE_OPTIONS = Set.of(
            "questions", "expect", "chunks", "index-key");

    @Override
    public Set<String> valueOptions() {
        return VALUE_OPTIONS;
    }

    @Override
    public int run(Args args) throws Exception {
        Path questionsFile = args.path("questions", Path.of("questions.json"));
        int expect = args.integer("expect", 0);
        if (expect < 0) {
            throw new CliException(ExitCodes.ARGUMENTS, "--expect не может быть отрицательным");
        }
        Path chunks = args.get("chunks") == null || args.get("chunks").isBlank()
                ? null : args.path("chunks");
        String indexKey = args.get("index-key");
        QuestionSet set = QuestionSet.load(questionsFile);
        QuestionValidator.Result result;
        try {
            result = QuestionValidator.validate(set, expect, chunks, indexKey);
        } catch (IllegalArgumentException e) {
            throw new CliException(ExitCodes.DATA, e.getMessage());
        }
        for (String note : result.notes()) {
            System.out.println("[validate-questions] " + note);
        }
        System.out.printf("[validate-questions] OK: %d вопросов, %d gold-чанков%n",
                result.questions(), result.goldChunks());
        return ExitCodes.SUCCESS;
    }

    @Override
    public String usage() {
        return """
                validate-questions — проверка questions.json без модели, сети и ключа

                  --questions FILE   набор вопросов (default questions.json)
                  --expect N         ожидаемое число вопросов (0 — не проверять)
                  --chunks FILE      chunks.jsonl индекса Day 21 или fixture
                  --index-key KEY    ключ gold (s1/s2/fixture); обязателен с --chunks

                Примеры:
                  mvn -q exec:java -Dexec.args="validate-questions --questions questions.json \\
                    --expect 10 --chunks data/index-s1/chunks.jsonl --index-key s1"
                  mvn -q exec:java -Dexec.args="validate-questions \\
                    --questions testdata/synthetic/questions.synthetic.json --expect 3 \\
                    --chunks testdata/synthetic/chunks.jsonl --index-key fixture"
                """;
    }
}
