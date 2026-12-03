package com.ilyalivingstone.aiadvent.day23.eval;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.Test;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.regex.Pattern;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

/** Проверяет, что скопированный gold-набор Day 22 не повреждён и содержит оба индекса. */
class QuestionsFileTest {

    private static final Pattern HEX = Pattern.compile("^[0-9a-f]{16}$");

    @Test
    void questionsFileHasTenQuestionsAndGoldForBothIndexes() throws Exception {
        Path file = Path.of("questions.json");
        assertTrue(Files.isRegularFile(file), "questions.json должен лежать в runner/");
        JsonNode root = new ObjectMapper().readTree(file.toFile());
        assertEquals(1, root.path("schema_version").asInt());
        JsonNode questions = root.path("questions");
        assertEquals(10, questions.size());
        List<String> ids = new ArrayList<>();
        for (int i = 0; i < questions.size(); i++) {
            JsonNode question = questions.get(i);
            String id = question.path("id").asText();
            ids.add(id);
            assertEquals("q%02d".formatted(i + 1), id);
            assertTrue(question.path("question").asText().length() > 0);
            JsonNode gold = question.path("gold");
            for (String index : List.of("s1", "s2")) {
                JsonNode indexGold = gold.path(index);
                assertTrue(indexGold.isObject(), id + ": нет gold." + index);
                List<String> chunks = ids(indexGold.path("chunk_ids"));
                List<String> required = ids(indexGold.path("required_chunk_ids"));
                assertTrue(chunks.containsAll(required),
                        id + "/" + index + ": required не подмножество chunk_ids");
            }
        }
        assertEquals(List.of("q01", "q02", "q03", "q04", "q05",
                "q06", "q07", "q08", "q09", "q10"), ids);
    }

    private static List<String> ids(JsonNode array) {
        assertTrue(array.isArray() && !array.isEmpty());
        List<String> ids = new ArrayList<>();
        array.forEach(node -> {
            assertTrue(node.isTextual() && HEX.matcher(node.asText()).matches(),
                    "chunk id должен быть 16 lowercase hex: " + node);
            ids.add(node.asText());
        });
        return ids;
    }
}
