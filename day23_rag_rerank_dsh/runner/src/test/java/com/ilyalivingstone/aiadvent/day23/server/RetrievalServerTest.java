package com.ilyalivingstone.aiadvent.day23.server;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.ilyalivingstone.aiadvent.day23.matrix.MatrixService;
import com.ilyalivingstone.aiadvent.day23.retrieval.RetrievalParams;
import com.ilyalivingstone.aiadvent.day23.retrieval.RetrieverFactory;
import com.ilyalivingstone.aiadvent.day23.testutil.SyntheticIndexFixture;
import com.ilyalivingstone.aiadvent.day23.testutil.SyntheticQuestions;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.time.Duration;
import java.util.Iterator;
import java.util.List;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

/** Offline-проверки loopback RetrievalServer: /health, /search, /batch. */
class RetrievalServerTest {

    private static final String TOKEN = "test-token-0123456789";
    private static final RetrievalParams PARAMS =
            new RetrievalParams(6, 6, 5, null, RetrievalParams.RRF_K);

    @TempDir
    Path tempDir;

    private RetrieverFactory.OpenedIndexes opened;
    private RetrievalServer server;
    private HttpClient client;
    private URI base;

    @BeforeEach
    void setUp() throws Exception {
        SyntheticIndexFixture.Fixture fixture = SyntheticIndexFixture.create(tempDir.resolve("fixture"));
        opened = RetrieverFactory.openAll(List.of(fixture.dir()),
                RetrieverFactory.HASH_256, null, true, true);
        server = new RetrievalServer(new MatrixService(opened.retrievers()), TOKEN);
        int port = server.start();
        base = URI.create("http://127.0.0.1:" + port);
        client = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(5)).build();
    }

    @AfterEach
    void tearDown() {
        if (server != null) {
            server.close();
        }
        if (opened != null) {
            opened.close();
        }
    }

    @Test
    void healthIsOpenAndListsIndexMetadata() throws Exception {
        HttpResponse<String> response = send("GET", "/health", null, null, null);
        assertEquals(200, response.statusCode(), response.body());
        JsonNode body = Json.MAPPER.readTree(response.body());
        assertTrue(body.path("ok").asBoolean());
        assertEquals(1, body.path("schema_version").asInt());
        assertEquals("day23-rerank-retrieval", body.path("service").asText());
        assertEquals("lucene-cosine", body.path("score_semantics").asText());
        assertEquals(1, body.path("indexes").size());
        JsonNode index = body.path("indexes").get(0);
        assertEquals("fixture", index.path("id").asText());
        assertEquals("structured", index.path("strategy").asText());
        assertEquals(6, index.path("chunks").asInt());
        assertEquals("hash-256", index.path("embedder").asText());
        assertEquals(256, index.path("dim").asInt());
        assertEquals("l2", index.path("normalize").asText());
        assertEquals(4, body.path("variants").size());
        assertEquals("vector", body.path("variants").get(0).asText());
        assertEquals("vector-rewrite", body.path("variants").get(3).asText());
        assertNoTextField(body);
    }

    @Test
    void searchRequiresTokenAndJsonContentType() throws Exception {
        String body = "{\"index\":\"fixture\",\"query\":\"fixture corpus keeps raw evidence 14 days\",\"top_k\":2}";
        HttpResponse<String> noToken = send("POST", "/search", null, "application/json", body);
        assertEquals(401, noToken.statusCode());
        assertEquals("unauthorized", Json.MAPPER.readTree(noToken.body()).path("error_code").asText());

        HttpResponse<String> wrongToken = send("POST", "/search", "wrong", "application/json", body);
        assertEquals(401, wrongToken.statusCode());

        HttpResponse<String> noContentType = send("POST", "/search", TOKEN, null, body);
        assertEquals(415, noContentType.statusCode());

        HttpResponse<String> textPlain = send("POST", "/search", TOKEN, "text/plain", body);
        assertEquals(415, textPlain.statusCode());

        HttpResponse<String> ok = send("POST", "/search", TOKEN, "application/json", body);
        assertEquals(200, ok.statusCode(), ok.body());
    }

    @Test
    void searchReturnsHitsWithoutPrivateText() throws Exception {
        ObjectNode request = SyntheticQuestions.MAPPER.createObjectNode();
        request.put("index", "fixture");
        request.put("query", SyntheticQuestions.S01_QUERY);
        request.put("top_k", 2);
        request.put("similarity_threshold", 0.0);
        HttpResponse<String> response = send("POST", "/search", TOKEN, "application/json",
                request.toString());
        assertEquals(200, response.statusCode(), response.body());
        JsonNode body = Json.MAPPER.readTree(response.body());
        assertTrue(body.path("ok").asBoolean());
        assertEquals(1, body.path("schema_version").asInt());
        assertEquals("fixture", body.path("index").path("id").asText());
        assertEquals("l2", body.path("index").path("normalize").asText());
        assertEquals(2, body.path("hits").size());
        JsonNode hit = body.path("hits").get(0);
        assertEquals(1, hit.path("rank").asInt());
        assertEquals("0000000000000002", hit.path("chunk_id").asText());
        assertTrue(hit.has("vector_score"));
        assertTrue(hit.has("vector_similarity"));
        assertTrue(hit.path("vector_similarity").asDouble() >= -1.0
                && hit.path("vector_similarity").asDouble() <= 1.0);
        assertTrue(hit.path("passes_threshold").asBoolean());
        assertNoTextField(body);
        assertFalse(response.body().contains("raw evidence"), "текст чанка не должен уходить в API");
        assertFalse(response.body().contains(SyntheticQuestions.S01_QUERY), "сырой query не возвращается");
    }

    @Test
    void searchAndRoutesValidateRequests() throws Exception {
        HttpResponse<String> unknown = send("POST", "/search", TOKEN, "application/json",
                "{\"index\":\"missing\",\"query\":\"fixture\"}");
        assertEquals(400, unknown.statusCode());
        assertEquals("index_unknown", Json.MAPPER.readTree(unknown.body()).path("error_code").asText());

        HttpResponse<String> badTopK = send("POST", "/search", TOKEN, "application/json",
                "{\"index\":\"fixture\",\"query\":\"fixture\",\"top_k\":0}");
        assertEquals(400, badTopK.statusCode());

        HttpResponse<String> badJson = send("POST", "/search", TOKEN, "application/json", "{");
        assertEquals(400, badJson.statusCode());

        HttpResponse<String> getSearch = send("GET", "/search", TOKEN, null, null);
        assertEquals(405, getSearch.statusCode());
        assertEquals("POST", getSearch.headers().firstValue("Allow").orElse(""));

        HttpResponse<String> getHealthAsPost = send("POST", "/health", TOKEN, "application/json", "{}");
        assertEquals(405, getHealthAsPost.statusCode());
        assertEquals("GET", getHealthAsPost.headers().firstValue("Allow").orElse(""));

        HttpResponse<String> unknownRoute = send("GET", "/unknown", null, null, null);
        assertEquals(404, unknownRoute.statusCode());
        assertEquals("route_not_found",
                Json.MAPPER.readTree(unknownRoute.body()).path("error_code").asText());

        HttpResponse<String> nestedSearch = send("GET", "/search/extra", null, null, null);
        assertEquals(404, nestedSearch.statusCode());
    }

    @Test
    void batchReturnsItemsAndAggregatesDeterministically() throws Exception {
        ObjectNode request = SyntheticQuestions.batchRequest(
                SyntheticQuestions.all(), List.of("fixture"),
                List.of("vector", "vector-filter-rerank", "hybrid-bm25", "vector-rewrite"),
                PARAMS, SyntheticQuestions.rewrites());
        HttpResponse<String> first = send("POST", "/batch", TOKEN, "application/json",
                request.toString());
        assertEquals(200, first.statusCode(), first.body());
        JsonNode body = Json.MAPPER.readTree(first.body());
        assertTrue(body.path("ok").asBoolean());
        assertEquals(12, body.path("items").size());
        assertEquals(4, body.path("aggregates").size());
        assertEquals(60, body.path("params").path("rrfK").asInt());
        assertEquals(6, body.path("params").path("candidatePool").asInt());
        assertEquals(1, body.path("indexes").size());
        assertEquals("fixture", body.path("indexes").get(0).path("id").asText());

        JsonNode v2 = findItem(body, "s01", "vector-filter-rerank");
        assertTrue(v2.path("status").asText().equals("ok"));
        assertTrue(v2.path("returned").size() > 0);
        assertTrue(v2.path("returned").get(0).has("rerank_score"));
        assertTrue(v2.has("noise_count"));
        assertTrue(v2.has("mrr_contribution"));

        JsonNode v4 = findItem(body, "s01", "vector-rewrite");
        assertTrue(v4.path("rewritten").asBoolean());
        assertEquals(12, v4.path("query_hash").asText().length());

        assertNoTextField(body);
        for (SyntheticQuestions.Q question : SyntheticQuestions.all()) {
            assertFalse(first.body().contains(question.query()), "сырой вопрос не должен возвращаться");
        }

        HttpResponse<String> second = send("POST", "/batch", TOKEN, "application/json",
                request.toString());
        assertEquals(200, second.statusCode(), second.body());
        JsonNode normalizedFirst = normalize(Json.MAPPER.readTree(first.body()));
        JsonNode normalizedSecond = normalize(Json.MAPPER.readTree(second.body()));
        assertEquals(normalizedFirst, normalizedSecond, "повторный batch должен быть идентичен");
    }

    @Test
    void batchValidationReturns400AndUnsupportedMediaTypeReturns415() throws Exception {
        ObjectNode badVariant = SyntheticQuestions.batchRequest(
                SyntheticQuestions.all().subList(0, 1), List.of("fixture"),
                List.of("dense"), PARAMS);
        HttpResponse<String> variant = send("POST", "/batch", TOKEN, "application/json",
                badVariant.toString());
        assertEquals(400, variant.statusCode(), variant.body());
        assertEquals("invalid_request",
                Json.MAPPER.readTree(variant.body()).path("error_code").asText());

        ObjectNode badParams = SyntheticQuestions.batchRequest(
                SyntheticQuestions.all().subList(0, 1), List.of("fixture"),
                List.of("vector"), PARAMS);
        ObjectNode params = badParams.putObject("params");
        params.put("preTopK", 2);
        params.put("postTopK", 5);
        HttpResponse<String> paramsResponse = send("POST", "/batch", TOKEN,
                "application/json", badParams.toString());
        assertEquals(400, paramsResponse.statusCode(), paramsResponse.body());

        ObjectNode badIndex = SyntheticQuestions.batchRequest(
                SyntheticQuestions.all().subList(0, 1), List.of("fixture"),
                List.of("vector"), PARAMS);
        badIndex.putArray("indexes").add("s9");
        HttpResponse<String> indexResponse = send("POST", "/batch", TOKEN,
                "application/json", badIndex.toString());
        assertEquals(400, indexResponse.statusCode(), indexResponse.body());

        HttpResponse<String> noContentType = send("POST", "/batch", TOKEN, null,
                badVariant.toString());
        assertEquals(415, noContentType.statusCode());
    }

    @Test
    void batchRequiresTokenAndRejectsOversizedBody() throws Exception {
        ObjectNode request = SyntheticQuestions.batchRequest(
                SyntheticQuestions.all(), List.of("fixture"), List.of("vector"), PARAMS);
        HttpResponse<String> noToken = send("POST", "/batch", null, "application/json",
                request.toString());
        assertEquals(401, noToken.statusCode());

        StringBuilder huge = new StringBuilder();
        huge.append("{\"pad\":\"");
        huge.append("x".repeat(RetrievalServer.MAX_BATCH_BODY_BYTES + 1024));
        huge.append("\"}");
        HttpResponse<String> tooLarge = send("POST", "/batch", TOKEN, "application/json",
                huge.toString());
        assertEquals(413, tooLarge.statusCode());
        assertEquals("body_too_large",
                Json.MAPPER.readTree(tooLarge.body()).path("error_code").asText());
    }

    @Test
    void nonL2IndexGives409ForBatchAndSearch() throws Exception {
        SyntheticIndexFixture.Fixture nonL2 = SyntheticIndexFixture.createWithMeta(
                tempDir.resolve("index-non-l2"), "structured", "none");
        try (RetrieverFactory.OpenedIndexes bad = RetrieverFactory.openAll(
                List.of(nonL2.dir()), RetrieverFactory.HASH_256, null, true, true);
             RetrievalServer badServer = new RetrievalServer(
                     new MatrixService(bad.retrievers()), TOKEN)) {
            int port = badServer.start();
            URI badBase = URI.create("http://127.0.0.1:" + port);
            ObjectNode request = SyntheticQuestions.batchRequest(
                    SyntheticQuestions.all().subList(0, 1), List.of("index-non-l2"),
                    List.of("vector"), PARAMS);
            HttpResponse<String> batch = client.send(
                    HttpRequest.newBuilder(badBase.resolve("/batch"))
                            .header(RetrievalServer.TOKEN_HEADER, TOKEN)
                            .header("Content-Type", "application/json")
                            .POST(HttpRequest.BodyPublishers.ofString(request.toString()))
                            .build(),
                    HttpResponse.BodyHandlers.ofString());
            assertEquals(409, batch.statusCode(), batch.body());
            assertEquals("unsupported_index_similarity",
                    Json.MAPPER.readTree(batch.body()).path("error_code").asText());

            HttpResponse<String> search = client.send(
                    HttpRequest.newBuilder(badBase.resolve("/search"))
                            .header(RetrievalServer.TOKEN_HEADER, TOKEN)
                            .header("Content-Type", "application/json")
                            .POST(HttpRequest.BodyPublishers.ofString(
                                    "{\"index\":\"index-non-l2\",\"query\":\"fixture\"}"))
                            .build(),
                    HttpResponse.BodyHandlers.ofString());
            assertEquals(409, search.statusCode(), search.body());
        }
    }

    private HttpResponse<String> send(String method, String path, String token,
                                      String contentType, String body) throws Exception {
        HttpRequest.Builder builder = HttpRequest.newBuilder(base.resolve(path))
                .timeout(Duration.ofSeconds(20));
        if (token != null) {
            builder.header(RetrievalServer.TOKEN_HEADER, token);
        }
        if (contentType != null) {
            builder.header("Content-Type", contentType);
        }
        if (body == null) {
            builder.method(method, HttpRequest.BodyPublishers.noBody());
        } else {
            builder.method(method, HttpRequest.BodyPublishers.ofString(body, StandardCharsets.UTF_8));
        }
        return client.send(builder.build(), HttpResponse.BodyHandlers.ofString());
    }

    private static JsonNode findItem(JsonNode body, String questionId, String variant) {
        for (JsonNode item : body.path("items")) {
            if (item.path("question_id").asText().equals(questionId)
                    && item.path("variant").asText().equals(variant)) {
                return item;
            }
        }
        throw new AssertionError("нет item " + questionId + "/" + variant);
    }

    private static JsonNode normalize(JsonNode node) {
        JsonNode copy = node.deepCopy();
        strip(copy);
        return copy;
    }

    private static void strip(JsonNode node) {
        if (node.isObject()) {
            ObjectNode object = (ObjectNode) node;
            object.remove("generated_at");
            object.remove("duration_ms");
            object.remove("duration_ms_total");
            Iterator<Map.Entry<String, JsonNode>> fields = object.fields();
            while (fields.hasNext()) {
                strip(fields.next().getValue());
            }
        } else if (node.isArray()) {
            node.forEach(RetrievalServerTest::strip);
        }
    }

    private static void assertNoTextField(JsonNode node) {
        if (node.isObject()) {
            ObjectNode object = (ObjectNode) node;
            assertFalse(object.has("text"), "в ответе не должно быть поля text");
            assertFalse(object.has("s_text"), "в ответе не должно быть поля s_text");
            Iterator<JsonNode> children = object.elements();
            while (children.hasNext()) {
                assertNoTextField(children.next());
            }
        } else if (node.isArray()) {
            node.forEach(RetrievalServerTest::assertNoTextField);
        }
    }
}
