package com.ilyalivingstone.aiadvent.day22.eval;

import com.ilyalivingstone.aiadvent.day22.index.ChunkJsonlReader;
import com.ilyalivingstone.aiadvent.day22.model.Chunk;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.regex.Pattern;

/**
 * Валидация контрольного набора: схема, число вопросов, gold и locator.
 *
 * <p>Повторяет проверки {@code tools/validate_questions.sh}, но на Java и с
 * доступом к {@link QuestionSet}. С {@code chunks.jsonl} проверяется, что
 * каждый gold-чанк существует, относится к {@code answer_documents} и
 * пересекается с {@code locator}.</p>
 */
public final class QuestionValidator {

    private static final Pattern HEX = Pattern.compile("^[0-9a-f]{16}$");

    /** Итог валидации: число вопросов и список проверенных gold-чанков. */
    public record Result(int questions, int goldChunks, List<String> notes) {
        public Result {
            notes = List.copyOf(notes);
        }
    }

    private QuestionValidator() {
    }

    /**
     * @param expect    ожидаемое число вопросов; {@code <= 0} — не проверять
     * @param chunksFile {@code chunks.jsonl} или {@code null}
     * @param indexKey  ключ gold (обязателен вместе с {@code chunksFile})
     */
    public static Result validate(QuestionSet set, int expect, Path chunksFile, String indexKey)
            throws IOException {
        List<String> notes = new ArrayList<>();
        if (expect > 0 && set.size() != expect) {
            throw new IllegalArgumentException("ожидалось вопросов: " + expect + ", найдено: " + set.size());
        }
        if (set.questions().isEmpty()) {
            throw new IllegalArgumentException("набор не содержит вопросов");
        }
        for (Question question : set.questions()) {
            if (question.requiredFacts().isEmpty()) {
                throw new IllegalArgumentException(question.id() + ": required_facts пуст");
            }
            for (String document : question.answerDocuments()) {
                if (document.startsWith("/") || document.contains("\\") || containsDotDot(document)) {
                    throw new IllegalArgumentException(question.id()
                            + ": answer_documents должен быть безопасным относительным путём: " + document);
                }
            }
            if (containsDotDot(question.locator().path())) {
                throw new IllegalArgumentException(question.id() + ": locator.path содержит '..'");
            }
        }
        notes.add("shape OK: " + set.size() + " вопросов, dataset=" + set.datasetId());
        if (chunksFile == null) {
            return new Result(set.size(), 0, notes);
        }
        if (indexKey == null || indexKey.isBlank()) {
            throw new IllegalArgumentException("с chunks.jsonl нужен index-key");
        }
        if (!Files.isRegularFile(chunksFile)) {
            throw new IOException("нет файла чанков: " + chunksFile);
        }
        set.requireGoldFor(indexKey);
        List<ChunkJsonlReader.Entry> entries;
        try {
            entries = ChunkJsonlReader.readAll(chunksFile);
        } catch (ChunkJsonlReader.ChunkFormatException e) {
            throw new IOException("битый " + chunksFile + ": " + e.getMessage(), e);
        }
        Map<String, Chunk> byId = new LinkedHashMap<>();
        for (ChunkJsonlReader.Entry entry : entries) {
            Chunk previous = byId.putIfAbsent(entry.chunk().id(), entry.chunk());
            if (previous != null) {
                throw new IllegalArgumentException("дубликат chunk_id=" + entry.chunk().id()
                        + " в " + chunksFile);
            }
        }
        int goldChunks = 0;
        for (Question question : set.questions()) {
            Question.Gold gold = question.goldFor(indexKey);
            for (String chunkId : gold.chunkIds()) {
                if (!HEX.matcher(chunkId).matches()) {
                    throw new IllegalArgumentException(question.id() + ": не-hex chunk id " + chunkId);
                }
                Chunk chunk = byId.get(chunkId);
                if (chunk == null) {
                    throw new IllegalArgumentException(question.id() + ": gold chunk " + chunkId
                            + " отсутствует в " + chunksFile);
                }
                if (!question.answerDocuments().contains(chunk.path())
                        && !question.locator().path().equals(chunk.path())) {
                    throw new IllegalArgumentException(question.id() + ": gold chunk " + chunkId
                            + " в " + chunk.path() + ", а answer_documents/locator — "
                            + question.locator().path());
                }
                if (chunk.endLine() < question.locator().startLine()
                        || chunk.startLine() > question.locator().endLine()) {
                    throw new IllegalArgumentException(question.id() + ": gold chunk " + chunkId
                            + " (" + chunk.lines() + ") не пересекается с locator "
                            + question.locator().lines());
                }
                goldChunks++;
            }
            notes.add(question.id() + ": gold " + indexKey + " OK (" + gold.requiredChunkIds().size()
                    + " required, " + gold.chunkIds().size() + " всего)");
        }
        notes.add("chunks OK: " + chunksFile + ", index-key=" + indexKey + ", gold-чанков=" + goldChunks);
        return new Result(set.size(), goldChunks, notes);
    }

    private static boolean containsDotDot(String path) {
        for (String segment : path.split("/", -1)) {
            if (segment.equals("..") || segment.equals(".")) {
                return true;
            }
        }
        return false;
    }
}
