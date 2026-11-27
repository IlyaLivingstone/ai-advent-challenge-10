package com.ilyalivingstone.aiadvent.day20.composition;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import tools.jackson.databind.json.JsonMapper;

/** Юнит-проверки трёх MCP-инструментов: search, summarize и saveToFile. */
class CompositionToolsUnitTest {

    private final JsonMapper jsonMapper = JsonMapper.builder().build();

    @Test
    void searchIsDeterministicAndEmptyModeReturnsSuccessfulEmptyResult() {
        SearchCorpusService search = new SearchCorpusService();

        Map<String, Object> first = search.search("MCP композиция", "normal");
        Map<String, Object> second = search.search("MCP композиция", "normal");
        assertThat(first).containsEntry("query", "MCP композиция")
                .containsEntry("mode", "normal")
                .containsEntry("empty", false)
                .containsEntry("source", "deterministic-mock-corpus");
        assertThat((List<?>) first.get("results")).isNotEmpty();
        assertThat(jsonMapper.writeValueAsString(first))
                .isEqualTo(jsonMapper.writeValueAsString(second));

        Map<String, Object> noMatch = search.search("совсем-нет-совпадений-987", "normal");
        assertThat(noMatch).containsEntry("empty", true).containsEntry("count", 0);
        assertThat((List<?>) noMatch.get("results")).isEmpty();

        Map<String, Object> forcedEmpty = search.search("MCP", "empty");
        assertThat(forcedEmpty).containsEntry("empty", true).containsEntry("count", 0);
        assertThatThrownBy(() -> search.search("MCP", "wrong"))
                .isInstanceOf(CompositionToolException.class)
                .hasMessageContaining("mode");
    }

    @Test
    void ordinaryNaturalQueriesNeverReturnNegativeErrorDocument() {
        SearchCorpusService search = new SearchCorpusService();
        List<String> naturalQueries = List.of(
                "Сделай отчёт для пользователя",
                "Обработай тему для отчёта",
                "подготовь сводку для меня",
                "MCP и композиция инструментов для живого сценария"
        );
        for (String query : naturalQueries) {
            Map<String, Object> result = search.search(query, "normal");
            assertThat(result).as("natural query: %s", query).containsEntry("empty", false);
            assertThat(resultIds(result)).as("natural query: %s", query)
                    .isNotEmpty()
                    .doesNotContain("doc-error");
        }

        // Слово summarize само по себе — обычный запрос, а не негативный сценарий.
        assertThat(resultIds(search.search("summarize", "normal"))).doesNotContain("doc-error");
        assertThat(resultIds(search.search("отчёт для меня", "normal"))).doesNotContain("doc-error");
        assertThat(resultIds(search.search("MCP", "empty"))).isEmpty();
    }

    @Test
    void negativeDocumentAppearsOnlyForExplicitNegativeRequest() {
        SearchCorpusService search = new SearchCorpusService();

        assertThat(resultIds(search.search("summarize-error", "normal")))
                .contains("doc-error");
        assertThat(resultIds(search.search("summarize error", "normal")))
                .contains("doc-error");
        assertThat(resultIds(search.search("negative", "normal")))
                .contains("doc-error");
        assertThat(resultIds(search.search("произвольный запрос", "negative")))
                .contains("doc-error");
        assertThat(resultIds(search.search("произвольный запрос", "error")))
                .contains("doc-error");

        Map<String, Object> negative = search.search("MCP", "negative");
        assertThat(negative).containsEntry("negativeRequested", true);
        assertThat(resultIds(negative)).contains("doc-error");
    }

    @SuppressWarnings("unchecked")
    private static List<String> resultIds(Map<String, Object> result) {
        return ((List<Map<String, Object>>) result.get("results")).stream()
                .map(item -> String.valueOf(item.get("id")))
                .toList();
    }

    @Test
    void summarizeRejectsEmptyAndForcedErrorAndExtractsSearchSources() {
        SummarizeService summarize = new SummarizeService(jsonMapper, null, false, "");

        Map<String, Object> summary = summarize.summarize("""
                {"results":[
                  {"id":"doc-mcp","title":"MCP","snippet":"JSON-RPC tools/call"},
                  {"id":"doc-composition","title":"Композиция","snippet":"выход → вход"}
                ]}
                """, "normal");
        assertThat(summary).containsEntry("empty", false)
                .containsEntry("sourceCount", 2)
                .containsEntry("model", "deterministic-extractive");
        assertThat(summary.get("sourceIds")).asList().containsExactly("doc-mcp", "doc-composition");
        assertThat(String.valueOf(summary.get("summary"))).contains("MCP", "Композиция");

        assertThatThrownBy(() -> summarize.summarize("", "normal"))
                .isInstanceOf(CompositionToolException.class)
                .hasMessageContaining("пустой вход");
        assertThatThrownBy(() -> summarize.summarize("непустой", "error"))
                .isInstanceOf(CompositionToolException.class)
                .hasMessageContaining("принудительная ошибка");
        assertThatThrownBy(() -> summarize.summarize("текст [[summarize-error]]", "normal"))
                .isInstanceOf(CompositionToolException.class)
                .hasMessageContaining("маркер");
    }

    @Test
    void saveToFileWritesAtomicallyAndRejectsUnsafeNames() throws Exception {
        Path directory = tempDir.resolve("files");
        CompositionFileStore files = new CompositionFileStore(jsonMapper, directory.toString());

        Map<String, Object> text = files.save("note.txt", "фактический текст", "text");
        assertThat(text).containsEntry("filename", "note.txt")
                .containsEntry("format", "text")
                .containsEntry("atomic", true)
                .containsEntry("overwritten", false);
        Path textFile = Path.of(String.valueOf(text.get("path")));
        assertThat(textFile).exists();
        assertThat(Files.readString(textFile)).isEqualTo("фактический текст");

        Map<String, Object> json = files.save("result.json", "{\"summary\":\"готово\"}", "json");
        Path jsonFile = Path.of(String.valueOf(json.get("path")));
        assertThat(jsonMapper.readTree(Files.readString(jsonFile)).path("summary").asString())
                .isEqualTo("готово");
        assertThat(String.valueOf(json.get("sha256"))).hasSize(64);

        Map<String, Object> overwritten = files.save("result.json", "{\"summary\":\"v2\"}", "json");
        assertThat(overwritten).containsEntry("overwritten", true);
        assertThat(files.list()).hasSize(2);
        assertThat(files.read("result.json")).contains("v2");

        assertThatThrownBy(() -> files.save("../escape.json", "data", "json"))
                .isInstanceOf(CompositionToolException.class)
                .hasMessageContaining("filename");
        assertThatThrownBy(() -> files.save("empty.json", "   ", "json"))
                .isInstanceOf(CompositionToolException.class)
                .hasMessageContaining("непустой content");
        assertThatThrownBy(() -> files.read("../escape.json"))
                .isInstanceOf(CompositionToolException.class);
        assertThat(directory.getParent().resolve("escape.json")).doesNotExist();
    }

    @TempDir
    Path tempDir;
}
