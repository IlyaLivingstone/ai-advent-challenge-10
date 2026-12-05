package com.ilyalivingstone.aiadvent.day25.server;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.ilyalivingstone.aiadvent.day25.model.Chunk;
import com.ilyalivingstone.aiadvent.day25.retrieval.RetrieverFactory;
import com.ilyalivingstone.aiadvent.day25.service.MemoryRetrievalService;
import com.ilyalivingstone.aiadvent.day25.testutil.SyntheticIndexFixture;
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
import java.util.ArrayList;
import java.util.Iterator;
import java.util.List;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

/**
 * Offline-проверки loopback MemoryServer: /health, /search, /context,
 * /compare и лимиты.
 */
class MemoryServerTest {

    private static final String TOKEN = "memory-test-token-0123456789";
    private static final String REQUIRED = "aaaaaaaaaaaaaaaa";
    private static final String LIMITS = "bbbbbbbbbbbbbbbb";
    private static final String MISSING = "9999999999999999";
    private static final String RAW_QUERY = "verified quotes rejected literal quote";
    private static final String RESTORED_QUERY =
            "retention policy keeps raw evidence for fourteen days";
    private static final String LIMITS_QUERY = "validator rejects more than three concurrent questions";

    @TempDir
    Path tempDir;

    private RetrieverFactory.OpenedIndexes opened;
    private MemoryServer server;
    private HttpClient client;
    private URI base;
    private Map<String, Chunk> chunks;

    @BeforeEach
    void setUp() throws Exception {
        SyntheticIndexFixture.Fixture fixture = SyntheticIndexFixture.createComparison(
                tempDir.resolve("comparison"));
        chunks = fixture.byId();
        opened = RetrieverFactory.openAll(List.of(fixture.dir()),
                RetrieverFactory.HASH_256, null, true, true);
        server = new MemoryServer(new MemoryRetrievalService(opened.retrievers()), TOKEN);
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
    void healthIsOpenAndListsDay25MetadataWithoutText() throws Exception {
        HttpResponse<String> response = send("GET", "/health", null, null, null);
        assertEquals(200, response.statusCode(), response.body());
        JsonNode body = Json.MAPPER.readTree(response.body());
        assertTrue(body.path("ok").asBoolean());
        assertEquals(1, body.path("schema_version").asInt());
        assertEquals("day25-memory-retrieval", body.path("service").asText());
        assertEquals("lucene-cosine", body.path("score_semantics").asText());
        assertEquals(1, body.path("indexes").size());
        JsonNode index = body.path("indexes").get(0);
        assertEquals("comparison", index.path("id").asText());
        assertEquals(8, index.path("chunks").asInt());
        assertEquals("structured", index.path("strategy").asText());
        assertEquals("hash-256", index.path("embedder").asText());
        assertEquals(256, index.path("dim").asInt());
        assertEquals("l2", index.path("normalize").asText());
        assertNoTextField(body);
    }

    @Test
    void searchRequiresTokenPostAndJsonContentType() throws Exception {
        String body = "{\"index\":\"comparison\",\"query\":\"" + RESTORED_QUERY + "\",\"top_k\":2}";
        HttpResponse<String> noToken = send("POST", "/search", null, "application/json", body);
        assertEquals(401, noToken.statusCode());
        assertEquals("unauthorized", read(noToken).path("error_code").asText());

        assertEquals(401, send("POST", "/search", "wrong", "application/json", body)
                .statusCode());

        HttpResponse<String> noContentType = send("POST", "/search", TOKEN, null, body);
        assertEquals(415, noContentType.statusCode());

        assertEquals(415, send("POST", "/search", TOKEN, "text/plain", body).statusCode());

        HttpResponse<String> get = send("GET", "/search", TOKEN, null, null);
        assertEquals(405, get.statusCode());
        assertEquals("POST", get.headers().firstValue("Allow").orElse(""));

        assertEquals(200, send("POST", "/search", TOKEN, "application/json", body).statusCode());
    }

    @Test
    void searchReturnsRankedHitsWithoutPrivateTextAndExactFormula() throws Exception {
        ObjectNode request = Json.MAPPER.createObjectNode();
        request.put("index", "comparison");
        request.put("query", RESTORED_QUERY);
        request.put("top_k", 3);

        HttpResponse<String> response = send("POST", "/search", TOKEN, "application/json",
                request.toString());
        assertEquals(200, response.statusCode(), response.body());
        JsonNode body = read(response);
        assertTrue(body.path("ok").asBoolean());
        assertEquals(1, body.path("schema_version").asInt());
        assertEquals("comparison", body.path("index").path("id").asText());
        assertEquals(8, body.path("index").path("chunks").asInt());
        assertEquals(3, body.path("params").path("top_k").asInt());
        assertEquals(3, body.path("hits").size());
        assertEquals(REQUIRED, body.path("hits").get(0).path("chunk_id").asText(),
                "restored-запрос должен находить gold-чанк первым");
        assertNoTextField(body);
        assertFalse(response.body().contains("The retention policy keeps raw evidence"),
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

        JsonNode second = read(send("POST", "/search", TOKEN, "application/json",
                request.toString()));
        assertEquals(normalize(body), normalize(second),
                "повторный search должен быть детерминированным");
    }

    @Test
    void contextReturnsExactTextAndMaxSimilarity() throws Exception {
        ObjectNode request = Json.MAPPER.createObjectNode();
        request.put("index", "comparison");
        request.put("query", RESTORED_QUERY);
        request.put("top_k", 3);
        JsonNode body = read(send("POST", "/context", TOKEN, "application/json",
                request.toString()));
        assertTrue(body.path("ok").asBoolean());
        assertEquals("comparison", body.path("index").path("id").asText());
        assertEquals(3, body.path("params").path("top_k").asInt());
        assertEquals(3, body.path("hits").size());

        double max = Double.NEGATIVE_INFINITY;
        for (JsonNode hit : body.path("hits")) {
            String chunkId = hit.path("chunk_id").asText();
            Chunk expected = chunks.get(chunkId);
            assertNotNull(expected);
            assertEquals(expected.text(), hit.path("text").asText(),
                    "text в /context должен совпадать с точным текстом чанка");
            max = Math.max(max, hit.path("vector_similarity").asDouble());
        }
        assertEquals(max, body.path("context_similarity").asDouble(), 2e-6,
                "context_similarity = max(vector_similarity)");
        assertTrue(body.path("context_similarity").asDouble() > 0.4,
                "restored-запрос даёт достаточный контекст");
    }

    @Test
    void contextSimilarityExposesWeakContext() throws Exception {
        ObjectNode request = Json.MAPPER.createObjectNode();
        request.put("index", "comparison");
        request.put("query", "zzz qqq xyz zzz");
        request.put("top_k", 3);
        JsonNode body = read(send("POST", "/context", TOKEN, "application/json",
                request.toString()));
        double max = Double.NEGATIVE_INFINITY;
        for (JsonNode hit : body.path("hits")) {
            max = Math.max(max, hit.path("vector_similarity").asDouble());
        }
        assertEquals(max, body.path("context_similarity").asDouble(), 2e-6);
        assertTrue(body.path("context_similarity").asDouble() < 0.4,
                "неродственный запрос даёт contextSimilarity < abstainThreshold=0.40");
    }

    @Test
    void compareRawMissRestoredHit() throws Exception {
        JsonNode body = read(send("POST", "/compare", TOKEN, "application/json",
                compareRequest(RAW_QUERY, RESTORED_QUERY, 2, List.of(REQUIRED),
                        List.of(REQUIRED)).toString()));
        assertTrue(body.path("ok").asBoolean());
        assertEquals(1, body.path("schema_version").asInt());
        assertEquals("comparison", body.path("index").path("id").asText());
        assertEquals(8, body.path("index").path("chunks").asInt());
        assertEquals("structured", body.path("index").path("strategy").asText());
        assertEquals(2, body.path("params").path("top_k").asInt());
        assertEquals(2, body.path("raw").path("hits").size());
        assertEquals(2, body.path("restored").path("hits").size());
        assertNoTextField(body);
        assertFalse(body.toString().contains(RAW_QUERY), "raw_query не эхо-цитируется");
        assertFalse(body.toString().contains(RESTORED_QUERY), "restored_query не эхо-цитируется");
        assertFalse(body.toString().contains("keeps raw evidence"),
                "текст чанка не должен уходить в /compare");

        JsonNode raw = body.path("raw");
        assertEquals(0, raw.path("required_ranks").get(0).asInt());
        assertEquals(0, raw.path("first_required_rank").asInt());
        assertFalse(raw.path("hit_at_top_k").asBoolean());
        assertFalse(raw.path("coverage_at_top_k").asBoolean());
        assertEquals(0.0, raw.path("mrr").asDouble());
        assertEquals(2, raw.path("noise_count").asInt());
        assertEquals(1.0, raw.path("noise_ratio").asDouble());

        JsonNode restored = body.path("restored");
        assertEquals(1, restored.path("required_ranks").get(0).asInt());
        assertEquals(1, restored.path("first_required_rank").asInt());
        assertTrue(restored.path("hit_at_top_k").asBoolean());
        assertTrue(restored.path("coverage_at_top_k").asBoolean());
        assertEquals(1.0, restored.path("mrr").asDouble());
        assertEquals(1, restored.path("noise_count").asInt());
        assertEquals(0.5, restored.path("noise_ratio").asDouble());

        // Те же index/topK, что /search: raw и restored — ровно его выдачи.
        assertEquals(search(RAW_QUERY, 2), ids(raw.path("hits")));
        assertEquals(search(RESTORED_QUERY, 2), ids(restored.path("hits")));
    }

    @Test
    void compareBothHitForSameQuery() throws Exception {
        JsonNode body = read(send("POST", "/compare", TOKEN, "application/json",
                compareRequest(RESTORED_QUERY, RESTORED_QUERY, 2, List.of(REQUIRED),
                        List.of(REQUIRED)).toString()));
        assertTrue(body.path("raw").path("hit_at_top_k").asBoolean());
        assertTrue(body.path("restored").path("hit_at_top_k").asBoolean());
        assertEquals(ids(body.path("raw").path("hits")),
                ids(body.path("restored").path("hits")));
        assertEquals(1.0, body.path("raw").path("mrr").asDouble());
        assertEquals(1.0, body.path("restored").path("mrr").asDouble());
    }

    @Test
    void compareNoHit() throws Exception {
        JsonNode body = read(send("POST", "/compare", TOKEN, "application/json",
                compareRequest(RAW_QUERY, RESTORED_QUERY, 2, List.of(MISSING),
                        List.of(MISSING)).toString()));
        for (String side : List.of("raw", "restored")) {
            JsonNode node = body.path(side);
            assertEquals(0, node.path("required_ranks").get(0).asInt());
            assertEquals(0, node.path("first_required_rank").asInt());
            assertFalse(node.path("hit_at_top_k").asBoolean());
            assertFalse(node.path("coverage_at_top_k").asBoolean());
            assertEquals(0.0, node.path("mrr").asDouble());
            assertEquals(2, node.path("noise_count").asInt());
            assertEquals(1.0, node.path("noise_ratio").asDouble());
        }
    }

    @Test
    void compareEmptyRequiredYieldsNullMetrics() throws Exception {
        JsonNode body = read(send("POST", "/compare", TOKEN, "application/json",
                compareRequest(RAW_QUERY, RESTORED_QUERY, 2, List.of(),
                        List.of(REQUIRED)).toString()));
        JsonNode restored = body.path("restored");
        assertEquals(0, restored.path("required_ranks").size());
        assertTrue(restored.path("first_required_rank").isNull());
        assertTrue(restored.path("hit_at_top_k").isNull());
        assertTrue(restored.path("coverage_at_top_k").isNull());
        assertTrue(restored.path("mrr").isNull());
        assertEquals(1, restored.path("noise_count").asInt());
        assertEquals(0.5, restored.path("noise_ratio").asDouble());
    }

    @Test
    void compareKeepsOrderAndDeduplicatesIds() throws Exception {
        JsonNode body = read(send("POST", "/compare", TOKEN, "application/json",
                compareRequest(LIMITS_QUERY, LIMITS_QUERY, 5, List.of(LIMITS, LIMITS),
                        List.of(LIMITS)).toString()));
        JsonNode side = body.path("restored");
        assertEquals(1, side.path("required_ranks").size(),
                "дубликаты required_chunk_ids дедуплицируются");
        assertEquals(1, side.path("required_ranks").get(0).asInt());
        assertTrue(side.path("hit_at_top_k").asBoolean());
        assertTrue(side.path("coverage_at_top_k").asBoolean());

        List<String> hitIds = ids(side.path("hits"));
        assertEquals(hitIds.size(), hitIds.stream().distinct().count(),
                "выдача не содержит дубликатов chunk_id");
        double previous = 1.1;
        for (JsonNode hit : side.path("hits")) {
            assertTrue(hit.path("vector_similarity").asDouble() <= previous,
                    "порядок по vector_similarity desc");
            previous = hit.path("vector_similarity").asDouble();
        }
        assertEquals(search(LIMITS_QUERY, 5), hitIds,
                "порядок совпадает с /search по тому же index/topK");
    }

    @Test
    void compareValidatesSchemaAndIndex() throws Exception {
        assertInvalidCompare(compareRequest(RAW_QUERY, RESTORED_QUERY, 2, List.of(), List.of())
                .without("raw_query"));
        assertInvalidCompare(compareRequest(RAW_QUERY, RESTORED_QUERY, 2, List.of(), List.of())
                .put("restored_query", "   "));
        assertInvalidCompare(compareRequest(RAW_QUERY, RESTORED_QUERY, 2, List.of(), List.of())
                .put("raw_query", 42));

        assertInvalidCompare(compareRequest(RAW_QUERY, RESTORED_QUERY, 0, List.of(), List.of()));
        assertInvalidCompare(compareRequest(RAW_QUERY, RESTORED_QUERY, 11, List.of(), List.of()));
        assertInvalidCompare(compareRequest(RAW_QUERY, RESTORED_QUERY, 2, List.of(), List.of())
                .put("top_k", "2"));

        ObjectNode badRequired = compareRequest(RAW_QUERY, RESTORED_QUERY, 2, List.of(), List.of());
        badRequired.putObject("required_chunk_ids");
        assertInvalidCompare(badRequired);

        ObjectNode badElement = compareRequest(RAW_QUERY, RESTORED_QUERY, 2, List.of(), List.of());
        badElement.putArray("required_chunk_ids").add(7);
        assertInvalidCompare(badElement);

        ObjectNode badGold = compareRequest(RAW_QUERY, RESTORED_QUERY, 2, List.of(), List.of());
        badGold.put("chunk_ids", "aaaaaaaaaaaaaaaa");
        assertInvalidCompare(badGold);

        assertInvalidCompare(compareRequest(RAW_QUERY, RESTORED_QUERY, 2, List.of(), List.of())
                .put("schema_version", 2));

        ObjectNode unknownIndex = compareRequest(RAW_QUERY, RESTORED_QUERY, 2, List.of(), List.of());
        unknownIndex.put("index", "missing");
        HttpResponse<String> unknown = send("POST", "/compare", TOKEN, "application/json",
                unknownIndex.toString());
        assertEquals(400, unknown.statusCode());
        assertEquals("index_unknown", read(unknown).path("error_code").asText());
    }

    @Test
    void compareRequiresTokenPostAndRejectsOversizedBody() throws Exception {
        String body = compareRequest(RAW_QUERY, RESTORED_QUERY, 2, List.of(), List.of()).toString();
        HttpResponse<String> noToken = send("POST", "/compare", null, "application/json", body);
        assertEquals(401, noToken.statusCode());
        assertEquals("unauthorized", read(noToken).path("error_code").asText());

        HttpResponse<String> get = send("GET", "/compare", TOKEN, null, null);
        assertEquals(405, get.statusCode());
        assertEquals("POST", get.headers().firstValue("Allow").orElse(""));

        HttpResponse<String> nested = send("POST", "/compare/extra", TOKEN,
                "application/json", body);
        assertEquals(404, nested.statusCode());

        HttpResponse<String> huge = send("POST", "/compare", TOKEN, "application/json",
                "{\"pad\":\"" + "x".repeat(MemoryServer.MAX_BODY_BYTES + 1024) + "\"}");
        assertEquals(413, huge.statusCode());
        assertEquals("body_too_large", read(huge).path("error_code").asText());
    }

    @Test
    void nonL2IndexRejectsAllRetrievalRoutesWith409() throws Exception {
        SyntheticIndexFixture.Fixture nonL2 = SyntheticIndexFixture.createWithMeta(
                tempDir.resolve("index-non-l2"), "structured", "none");
        try (RetrieverFactory.OpenedIndexes bad = RetrieverFactory.openAll(
                List.of(nonL2.dir()), RetrieverFactory.HASH_256, null, true, true);
             MemoryServer badServer = new MemoryServer(
                     new MemoryRetrievalService(bad.retrievers()), TOKEN)) {
            URI badBase = URI.create("http://127.0.0.1:" + badServer.start());

            ObjectNode search = Json.MAPPER.createObjectNode();
            search.put("index", "index-non-l2");
            search.put("query", RESTORED_QUERY);
            assertEquals(409, send(badBase, "POST", "/search", TOKEN, "application/json",
                    search.toString()).statusCode());

            ObjectNode compare = Json.MAPPER.createObjectNode();
            compare.put("index", "index-non-l2");
            compare.put("raw_query", RAW_QUERY);
            compare.put("restored_query", RESTORED_QUERY);
            compare.put("top_k", 2);
            HttpResponse<String> response = send(badBase, "POST", "/compare", TOKEN,
                    "application/json", compare.toString());
            assertEquals(409, response.statusCode(), response.body());
            assertEquals("unsupported_index_similarity",
                    read(response).path("error_code").asText());
        }
    }

    private ObjectNode compareRequest(String raw, String restored, int topK,
                                      List<String> required, List<String> gold) {
        ObjectNode request = Json.MAPPER.createObjectNode();
        request.put("index", "comparison");
        request.put("raw_query", raw);
        request.put("restored_query", restored);
        request.put("top_k", topK);
        var requiredArray = request.putArray("required_chunk_ids");
        required.forEach(requiredArray::add);
        var goldArray = request.putArray("chunk_ids");
        gold.forEach(goldArray::add);
        return request;
    }

    private List<String> search(String query, int topK) throws Exception {
        ObjectNode request = Json.MAPPER.createObjectNode();
        request.put("index", "comparison");
        request.put("query", query);
        request.put("top_k", topK);
        JsonNode body = read(send("POST", "/search", TOKEN, "application/json",
                request.toString()));
        return ids(body.path("hits"));
    }

    private void assertInvalidCompare(ObjectNode request) throws Exception {
        HttpResponse<String> response = send("POST", "/compare", TOKEN,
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
            builder.header(MemoryServer.TOKEN_HEADER, token);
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

    private static List<String> ids(JsonNode hits) {
        List<String> ids = new ArrayList<>();
        hits.forEach(hit -> ids.add(hit.path("chunk_id").asText()));
        return ids;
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
            node.forEach(MemoryServerTest::strip);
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
            node.forEach(MemoryServerTest::assertNoTextField);
        }
    }
}
