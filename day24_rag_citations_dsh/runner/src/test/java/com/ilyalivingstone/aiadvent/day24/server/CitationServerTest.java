package com.ilyalivingstone.aiadvent.day24.server;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.ilyalivingstone.aiadvent.day24.model.Chunk;
import com.ilyalivingstone.aiadvent.day24.retrieval.RetrieverFactory;
import com.ilyalivingstone.aiadvent.day24.service.CitationService;
import com.ilyalivingstone.aiadvent.day24.testutil.SyntheticIndexFixture;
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

/** Offline-проверки loopback CitationServer: /health, /search, /context, лимиты. */
class CitationServerTest {

    private static final String TOKEN = "citation-test-token-0123456789";
    private static final String QUERY = "fixture corpus keeps raw evidence for 14 days";

    @TempDir
    Path tempDir;

    private RetrieverFactory.OpenedIndexes opened;
    private CitationServer server;
    private HttpClient client;
    private URI base;
    private Map<String, Chunk> chunks;

    @BeforeEach
    void setUp() throws Exception {
        SyntheticIndexFixture.Fixture fixture = SyntheticIndexFixture.create(
                tempDir.resolve("fixture"));
        chunks = fixture.byId();
        opened = RetrieverFactory.openAll(List.of(fixture.dir()),
                RetrieverFactory.HASH_256, null, true, true);
        server = new CitationServer(new CitationService(opened.retrievers()), TOKEN);
        base = URI.create("http://127.0.0.1:" + server.start());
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
    void healthIsOpenAndListsDay24MetadataWithoutText() throws Exception {
        HttpResponse<String> response = send("GET", "/health", null, null, null);
        assertEquals(200, response.statusCode(), response.body());
        JsonNode body = Json.MAPPER.readTree(response.body());
        assertTrue(body.path("ok").asBoolean());
        assertEquals(1, body.path("schema_version").asInt());
        assertEquals("day24-citations-retrieval", body.path("service").asText());
        assertEquals("lucene-cosine", body.path("score_semantics").asText());
        assertEquals(1, body.path("indexes").size());
        JsonNode index = body.path("indexes").get(0);
        assertEquals("fixture", index.path("id").asText());
        assertEquals(8, index.path("chunks").asInt());
        assertEquals("structured", index.path("strategy").asText());
        assertEquals("hash-256", index.path("embedder").asText());
        assertEquals(256, index.path("dim").asInt());
        assertEquals("l2", index.path("normalize").asText());
        assertFalse(body.has("variants"), "Day 24 не публикует матрицу вариантов");
        assertNoTextField(body);
    }

    @Test
    void searchRequiresTokenPostAndJsonContentType() throws Exception {
        String body = "{\"index\":\"fixture\",\"query\":\"" + QUERY + "\",\"top_k\":2}";
        HttpResponse<String> noToken = send("POST", "/search", null, "application/json", body);
        assertEquals(401, noToken.statusCode());
        assertEquals("unauthorized", read(noToken).path("error_code").asText());

        HttpResponse<String> wrongToken = send("POST", "/search", "wrong", "application/json", body);
        assertEquals(401, wrongToken.statusCode());

        HttpResponse<String> noContentType = send("POST", "/search", TOKEN, null, body);
        assertEquals(415, noContentType.statusCode());

        HttpResponse<String> textPlain = send("POST", "/search", TOKEN, "text/plain", body);
        assertEquals(415, textPlain.statusCode());

        HttpResponse<String> get = send("GET", "/search", TOKEN, null, null);
        assertEquals(405, get.statusCode());
        assertEquals("POST", get.headers().firstValue("Allow").orElse(""));

        HttpResponse<String> ok = send("POST", "/search", TOKEN, "application/json", body);
        assertEquals(200, ok.statusCode(), ok.body());
    }

    @Test
    void searchReturnsRankedHitsWithoutPrivateTextAndExactFormula() throws Exception {
        ObjectNode request = Json.MAPPER.createObjectNode();
        request.put("index", "fixture");
        request.put("query", QUERY);
        request.put("top_k", 3);

        HttpResponse<String> response = send("POST", "/search", TOKEN, "application/json",
                request.toString());
        assertEquals(200, response.statusCode(), response.body());
        JsonNode body = read(response);
        assertTrue(body.path("ok").asBoolean());
        assertEquals(1, body.path("schema_version").asInt());
        assertEquals("fixture", body.path("index").path("id").asText());
        assertEquals(8, body.path("index").path("chunks").asInt());
        assertEquals(3, body.path("params").path("top_k").asInt());
        assertEquals(3, body.path("hits").size());
        assertNoTextField(body);
        assertFalse(response.body().contains("The fixture corpus keeps raw evidence"),
                "текст чанка не должен уходить в /search");

        double previous = 1.1;
        for (int i = 0; i < body.path("hits").size(); i++) {
            JsonNode hit = body.path("hits").get(i);
            assertEquals(i + 1, hit.path("rank").asInt());
            String chunkId = hit.path("chunk_id").asText();
            Chunk expected = chunks.get(chunkId);
            assertNotNull(expected, "выдача содержит только chunk_id fixture-индекса");
            assertEquals(expected.path(), hit.path("file").asText());
            assertEquals(expected.startLine() + "-" + expected.endLine(), hit.path("lines").asText());
            double score = hit.path("vector_score").asDouble();
            double similarity = hit.path("vector_similarity").asDouble();
            assertTrue(Math.abs(similarity - (2.0 * score - 1.0)) <= 2e-6,
                    "vector_similarity = 2*score-1 (6 знаков)");
            assertTrue(similarity <= previous, "порядок по vector_similarity desc");
            previous = similarity;
        }

        HttpResponse<String> second = send("POST", "/search", TOKEN, "application/json",
                request.toString());
        assertEquals(normalize(body), normalize(read(second)),
                "повторный search должен быть детерминированным");
    }

    @Test
    void contextReturnsExactTextAndWeakContextEvidence() throws Exception {
        ObjectNode first = contextRequest(3, 0.4);
        JsonNode body = read(send("POST", "/context", TOKEN, "application/json", first.toString()));
        assertTrue(body.path("ok").asBoolean());
        assertEquals("fixture", body.path("index").path("id").asText());
        assertEquals(3, body.path("params").path("top_k").asInt());
        assertEquals(0.4, body.path("params").path("abstain_threshold").asDouble());
        double similarity = body.path("context_similarity").asDouble();
        assertTrue(similarity >= -1.0 && similarity <= 1.0);
        assertEquals(3, body.path("hits").size());
        for (JsonNode hit : body.path("hits")) {
            String chunkId = hit.path("chunk_id").asText();
            Chunk expected = chunks.get(chunkId);
            assertNotNull(expected);
            assertEquals(expected.text(), hit.path("text").asText(),
                    "text в /context должен совпадать с точным текстом чанка");
        }

        ObjectNode strong = contextRequest(3, similarity);
        JsonNode strongBody = read(send("POST", "/context", TOKEN, "application/json",
                strong.toString()));
        assertEquals("strong_context", strongBody.path("abstain_evidence").asText(),
                "порог сравнивается строго: similarity < threshold — false");

        ObjectNode weak = contextRequest(3, 1.0);
        JsonNode weakBody = read(send("POST", "/context", TOKEN, "application/json",
                weak.toString()));
        if (similarity < 1.0) {
            assertEquals("weak_context", weakBody.path("abstain_evidence").asText());
        }
    }

    @Test
    void contextValidatesRequestAndIndex() throws Exception {
        HttpResponse<String> noToken = send("POST", "/context", null, "application/json",
                contextRequest(3, 0.4).toString());
        assertEquals(401, noToken.statusCode());

        HttpResponse<String> get = send("GET", "/context", TOKEN, null, null);
        assertEquals(405, get.statusCode());

        HttpResponse<String> nested = send("POST", "/context/extra", TOKEN,
                "application/json", contextRequest(3, 0.4).toString());
        assertEquals(404, nested.statusCode());
        assertEquals("route_not_found", read(nested).path("error_code").asText());

        assertInvalid(contextRequest(0, 0.4));
        assertInvalid(contextRequest(11, 0.4));
        assertInvalid(contextRequest(3, -0.1));
        assertInvalid(contextRequest(3, 1.1));

        ObjectNode nullThreshold = contextRequest(3, 0.4);
        nullThreshold.putNull("abstain_threshold");
        assertInvalid(nullThreshold);

        ObjectNode unknownIndex = contextRequest(3, 0.4);
        unknownIndex.put("index", "missing");
        HttpResponse<String> unknown = send("POST", "/context", TOKEN, "application/json",
                unknownIndex.toString());
        assertEquals(400, unknown.statusCode());
        assertEquals("index_unknown", read(unknown).path("error_code").asText());

        ObjectNode blankQuery = contextRequest(3, 0.4);
        blankQuery.put("query", "   ");
        assertInvalid(blankQuery);
    }

    @Test
    void verifyCitationsRouteIsAbsent() throws Exception {
        ObjectNode request = Json.MAPPER.createObjectNode();
        request.put("index", "fixture");
        String body = request.toString();

        HttpResponse<String> post = send("POST", "/verify-citations", TOKEN,
                "application/json", body);
        assertEquals(404, post.statusCode(), post.body());
        assertEquals("route_not_found", read(post).path("error_code").asText());

        HttpResponse<String> noToken = send("POST", "/verify-citations", null,
                "application/json", body);
        assertEquals(404, noToken.statusCode(),
                "маршрут отсутствует, а не требует token");

        HttpResponse<String> get = send("GET", "/verify-citations", TOKEN, null, null);
        assertEquals(404, get.statusCode());
    }

    @Test
    void oversizedBodyIsRejected() throws Exception {
        String huge = "{\"pad\":\"" + "x".repeat(CitationServer.MAX_BODY_BYTES + 1024) + "\"}";
        HttpResponse<String> response = send("POST", "/search", TOKEN, "application/json", huge);
        assertEquals(413, response.statusCode());
        assertEquals("body_too_large", read(response).path("error_code").asText());
    }

    @Test
    void nonL2IndexRejectsContextAndSearchWith409() throws Exception {
        SyntheticIndexFixture.Fixture nonL2 = SyntheticIndexFixture.createWithMeta(
                tempDir.resolve("index-non-l2"), "structured", "none");
        try (RetrieverFactory.OpenedIndexes bad = RetrieverFactory.openAll(
                List.of(nonL2.dir()), RetrieverFactory.HASH_256, null, true, true);
             CitationServer badServer = new CitationServer(
                     new CitationService(bad.retrievers()), TOKEN)) {
            URI badBase = URI.create("http://127.0.0.1:" + badServer.start());
            ObjectNode request = Json.MAPPER.createObjectNode();
            request.put("index", "index-non-l2");
            request.put("query", QUERY);
            request.put("top_k", 3);

            HttpResponse<String> search = send(badBase, "POST", "/search", TOKEN,
                    "application/json", request.toString());
            assertEquals(409, search.statusCode(), search.body());
            assertEquals("unsupported_index_similarity",
                    read(search).path("error_code").asText());

            HttpResponse<String> context = send(badBase, "POST", "/context", TOKEN,
                    "application/json", request.toString());
            assertEquals(409, context.statusCode(), context.body());
            assertEquals("unsupported_index_similarity",
                    read(context).path("error_code").asText());
        }
    }

    private ObjectNode contextRequest(int topK, double threshold) {
        ObjectNode request = Json.MAPPER.createObjectNode();
        request.put("index", "fixture");
        request.put("query", QUERY);
        request.put("top_k", topK);
        request.put("abstain_threshold", threshold);
        return request;
    }

    private void assertInvalid(ObjectNode request) throws Exception {
        HttpResponse<String> response = send("POST", "/context", TOKEN,
                "application/json", request.toString());
        assertEquals(400, response.statusCode(), response.body());
        assertEquals("invalid_request", read(response).path("error_code").asText());
    }

    private HttpResponse<String> send(String method, String path, String token,
                                      String contentType, String body) throws Exception {
        return send(base, method, path, token, contentType, body);
    }

    private HttpResponse<String> send(URI targetBase, String method, String path, String token,
                                      String contentType, String body) throws Exception {
        HttpRequest.Builder builder = HttpRequest.newBuilder(targetBase.resolve(path))
                .timeout(Duration.ofSeconds(20));
        if (token != null) {
            builder.header(CitationServer.TOKEN_HEADER, token);
        }
        if (contentType != null) {
            builder.header("Content-Type", contentType);
        }
        builder.method(method, body == null
                ? HttpRequest.BodyPublishers.noBody()
                : HttpRequest.BodyPublishers.ofString(body, StandardCharsets.UTF_8));
        return client.send(builder.build(), HttpResponse.BodyHandlers.ofString());
    }

    private static JsonNode read(HttpResponse<String> response) throws Exception {
        return Json.MAPPER.readTree(response.body());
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
            node.forEach(CitationServerTest::strip);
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
            node.forEach(CitationServerTest::assertNoTextField);
        }
    }
}
