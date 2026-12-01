package com.ilyalivingstone.aiadvent.day22.eval;

import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.regex.Pattern;

/**
 * Один вопрос контрольного набора Day 22.
 *
 * <p>Модель читается из {@code questions.json}; {@code expected_answer} и
 * {@code required_facts} нужны только ревьюеру и никогда не попадают в
 * prompt (это проверяет {@code PromptBuilderTest}). Gold-чанки заданы
 * отдельно для каждого индекса ({@code s1}/{@code s2}/fixture), потому что
 * S1 и S2 режут корпус по-разному.</p>
 */
public record Question(
        String id,
        String type,
        String difficulty,
        String question,
        String expectedAnswer,
        List<String> requiredFacts,
        List<String> answerDocuments,
        Locator locator,
        Map<String, Gold> gold,
        String sourceCheck) {

    private static final Pattern HEX_ID = Pattern.compile("^[0-9a-f]{16}$");

    public Question {
        id = requireText(id, "id");
        type = requireText(type, "type");
        difficulty = requireText(difficulty, "difficulty");
        question = requireText(question, "question");
        expectedAnswer = requireText(expectedAnswer, "expected_answer");
        requiredFacts = List.copyOf(Objects.requireNonNull(requiredFacts, "required_facts"));
        if (requiredFacts.isEmpty()) {
            throw new IllegalArgumentException(id + ": required_facts must not be empty");
        }
        answerDocuments = List.copyOf(Objects.requireNonNull(answerDocuments, "answer_documents"));
        if (answerDocuments.isEmpty()) {
            throw new IllegalArgumentException(id + ": answer_documents must not be empty");
        }
        Objects.requireNonNull(locator, "locator");
        gold = Map.copyOf(Objects.requireNonNull(gold, "gold"));
        if (gold.isEmpty()) {
            throw new IllegalArgumentException(id + ": gold must not be empty");
        }
        sourceCheck = sourceCheck == null ? "" : sourceCheck;
    }

    /** Gold для конкретного индекса; отсутствие — ошибка набора, а не пустой hit. */
    public Gold goldFor(String indexKey) {
        Gold value = gold.get(indexKey);
        if (value == null) {
            throw new IllegalArgumentException("вопрос " + id + " не содержит gold для индекса '"
                    + indexKey + "' (есть: " + gold.keySet() + ")");
        }
        return value;
    }

    /** Диапазон строк исходного документа, по которому проверялся факт. */
    public record Locator(String path, int startLine, int endLine) {

        public Locator {
            path = requireText(path, "locator.path");
            if (path.startsWith("/") || path.contains("\\")
                    || List.of(path.split("/", -1)).contains("..")) {
                throw new IllegalArgumentException("locator.path must be a safe relative POSIX path: " + path);
            }
            if (startLine < 1 || endLine < startLine) {
                throw new IllegalArgumentException("bad locator range " + startLine + "-" + endLine
                        + " in " + path);
            }
        }

        public String lines() {
            return startLine + "-" + endLine;
        }
    }

    /**
     * Gold-чанки одного индекса.
     *
     * @param chunkIds         все чанки, содержащие evidence
     * @param requiredChunkIds минимальный набор, покрывающий все required_facts
     */
    public record Gold(List<String> chunkIds, List<String> requiredChunkIds) {

        public Gold {
            chunkIds = List.copyOf(Objects.requireNonNull(chunkIds, "chunk_ids"));
            requiredChunkIds = List.copyOf(Objects.requireNonNull(requiredChunkIds, "required_chunk_ids"));
            if (chunkIds.isEmpty() || requiredChunkIds.isEmpty()) {
                throw new IllegalArgumentException("gold chunk ids must not be empty");
            }
            for (String id : chunkIds) {
                requireChunkId(id);
            }
            for (String id : requiredChunkIds) {
                requireChunkId(id);
            }
            if (!chunkIds.containsAll(requiredChunkIds)) {
                throw new IllegalArgumentException("required_chunk_ids must be a subset of chunk_ids: "
                        + requiredChunkIds + " vs " + chunkIds);
            }
        }

        private static void requireChunkId(String id) {
            if (id == null || !HEX_ID.matcher(id).matches()) {
                throw new IllegalArgumentException("chunk id must be 16 lowercase hex characters: " + id);
            }
        }
    }

    private static String requireText(String value, String field) {
        if (value == null || value.isBlank()) {
            throw new IllegalArgumentException(field + " must not be blank");
        }
        return value;
    }
}
