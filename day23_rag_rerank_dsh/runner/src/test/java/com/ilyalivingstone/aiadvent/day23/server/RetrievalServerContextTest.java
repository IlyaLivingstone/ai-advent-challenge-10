package com.ilyalivingstone.aiadvent.day23.server;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.ilyalivingstone.aiadvent.day23.matrix.MatrixService;
import com.ilyalivingstone.aiadvent.day23.model.Chunk;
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
import java.time.Instant;
import java.util.ArrayList;
import java.util.Iterator;
import java.util.List;
import java.util.Map;
import java.util.Set;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

/** Offline synthetic-fixture проверки ручного token+loopback POST /context. */
class RetrievalServerContextTest {

    private static final String TOKEN = "context-test-token-0123456789";
    private static final RetrievalParams PARAMS =
            new RetrievalParams(6, 6, 3, 0.0, RetrievalParams.RRF_K);

    @TempDir
    Path tempDir;

    private RetrieverFactory.OpenedIndexes opened;
    private RetrievalServer server;
    private HttpClient client;
    private URI base;
    private Map<String, Chunk> chunks;

    @BeforeEach
    void setUp() throws Exception {
        SyntheticIndexFixture.Fixture s1 = SyntheticIndexFixture.createWithMeta(
                tempDir.resolve("index-s1"), "structured", "l2");
        SyntheticIndexFixture.Fixture s2 = SyntheticIndexFixture.createWithMeta(
                tempDir.resolve("index-s2"), "fixed", "l2");
        chunks = s1.byId();
        opened = RetrieverFactory.openAll(List.of(s1.dir(), s2.dir()),
                RetrieverFactory.HASH_256, null, true, true);
        server = new RetrievalServer(new MatrixService(opened.retrievers()), TOKEN);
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
    void vectorReturnsTextAndExactContractWithoutQueryFields() throws Exception {
        ObjectNode request = contextRequest("s1", "vector", 0.0);
        request.put("rewritten_query", SyntheticQuestions.S02_QUERY);

        JsonNode body = contextOk(request);
        assertTrue(body.path("ok").asBoolean());
        assertEquals(1, body.path("schema_version").asInt());
        Instant.parse(body.path("generated_at").asText());
        assertEquals("s1", body.path("index").path("id").asText());
        assertEquals("structured", body.path("index").path("strategy").asText());
        assertEquals(2, body.path("index").size());
        assertEquals("vector", body.path("variant").asText());
        assertFalse(body.path("rewritten").asBoolean());
        assertEquals(6, body.path("params").path("candidatePool").asInt());
        assertEquals(6, body.path("params").path("preTopK").asInt());
        assertEquals(3, body.path("params").path("postTopK").asInt());
        assertEquals(0.0, body.path("params").path("similarityThreshold").asDouble());
        assertEquals(4, body.path("params").size());
        assertTrue(body.path("duration_ms").asLong() >= 0);
        assertNoQueryFields(body);

        assertEquals(3, body.path("hits").size());
        assertEquals("0000000000000002", body.path("hits").get(0).path("chunk_id").asText(),
                "V1 должен игнорировать rewritten_query");
        assertHitsMatchFixture(body);
        for (JsonNode hit : body.path("hits")) {
            assertTrue(hit.path("scores").path("vector_score").isNumber());
            assertTrue(hit.path("scores").path("vector_similarity").isNumber());
            assertTrue(hit.path("scores").path("bm25_score").isNull());
            assertTrue(hit.path("scores").path("rerank_score").isNull());
            assertTrue(hit.path("scores").path("passes_threshold").asBoolean());
        }
    }

    @Test
    void hybridAndFilterRerankUseVariantEngineAndIgnoreRewrite() throws Exception {
        ObjectNode hybridRequest = contextRequest("s2", "hybrid-bm25", null);
        hybridRequest.put("rewritten_query", SyntheticQuestions.S02_QUERY);
        JsonNode hybrid = contextOk(hybridRequest);
        assertEquals("s2", hybrid.path("index").path("id").asText());
        assertEquals("fixed", hybrid.path("index").path("strategy").asText());
        assertTrue(hybrid.path("params").path("similarityThreshold").isNull());
        assertFalse(hybrid.path("rewritten").asBoolean());
        assertFalse(hybrid.path("hits").isEmpty());
        assertEquals("0000000000000002", hybrid.path("hits").get(0).path("chunk_id").asText(),
                "hybrid должен использовать исходный query");
        for (JsonNode hit : hybrid.path("hits")) {
            assertTrue(hit.path("scores").path("rrf_score").isNumber());
            assertTrue(hit.path("scores").path("rerank_score").isNull());
        }
        assertHitsMatchFixture(hybrid);

        ObjectNode v2Request = contextRequest("s1", "vector-filter-rerank", null);
        v2Request.put("rewritten_query", SyntheticQuestions.S02_QUERY);
        JsonNode v2 = contextOk(v2Request);
        assertFalse(v2.path("rewritten").asBoolean());
        assertFalse(v2.path("hits").isEmpty());
        assertEquals("0000000000000002", v2.path("hits").get(0).path("chunk_id").asText(),
                "V2 должен использовать исходный query");
        for (JsonNode hit : v2.path("hits")) {
            assertTrue(hit.path("scores").path("rerank_score").isNumber());
        }
        assertHitsMatchFixture(v2);
        assertNoQueryFields(hybrid);
        assertNoQueryFields(v2);
    }

    @Test
    void vectorRewriteUsesRewrittenQueryInsteadOfOriginal() throws Exception {
        ObjectNode rewrittenRequest = contextRequest("s1", "vector-rewrite", 0.0);
        rewrittenRequest.put("rewritten_query", SyntheticQuestions.S02_QUERY);
        JsonNode rewritten = contextOk(rewrittenRequest);
        assertTrue(rewritten.path("rewritten").asBoolean());
        assertEquals("vector-rewrite", rewritten.path("variant").asText());

        ObjectNode baselineRequest = contextRequest("s1", "vector", 0.0);
        baselineRequest.put("query", SyntheticQuestions.S02_QUERY);
        JsonNode baseline = contextOk(baselineRequest);
        assertEquals(chunkIds(baseline), chunkIds(rewritten),
                "V4 должен повторять vector для effective rewritten_query");
        assertEquals("0000000000000004", rewritten.path("hits").get(0).path("chunk_id").asText());
        assertHitsMatchFixture(rewritten);
        assertNoQueryFields(rewritten);
    }

    @Test
    void vectorRewriteMissingNullOrBlankFailsWithoutFallback() throws Exception {
        ObjectNode missing = contextRequest("s1", "vector-rewrite", 0.0);
        assertRewriteMissing(missing);

        ObjectNode nullRewrite = contextRequest("s1", "vector-rewrite", 0.0);
        nullRewrite.putNull("rewritten_query");
        assertRewriteMissing(nullRewrite);

        ObjectNode blank = contextRequest("s1", "vector-rewrite", 0.0);
        blank.put("rewritten_query", " \n\t");
        assertRewriteMissing(blank);
    }

    @Test
    void onlyContextSerializesChunkText() throws Exception {
        JsonNode health = read(send("GET", "/health", null, null, null));
        assertNoTextField(health);

        ObjectNode searchRequest = Json.MAPPER.createObjectNode();
        searchRequest.put("index", "s1");
        searchRequest.put("query", SyntheticQuestions.S01_QUERY);
        searchRequest.put("top_k", 2);
        HttpResponse<String> searchResponse = send("POST", "/search", TOKEN,
                "application/json", searchRequest.toString());
        assertEquals(200, searchResponse.statusCode());
        assertNoTextField(read(searchResponse));

        ObjectNode batchRequest = SyntheticQuestions.batchRequest(
                SyntheticQuestions.all().subList(0, 1), List.of("s1"), List.of("vector"), PARAMS);
        HttpResponse<String> batchResponse = send("POST", "/batch", TOKEN,
                "application/json", batchRequest.toString());
        assertEquals(200, batchResponse.statusCode());
        assertNoTextField(read(batchResponse));

        JsonNode context = contextOk(contextRequest("s1", "vector", 0.0));
        assertFalse(context.path("hits").isEmpty());
        assertTrue(context.path("hits").get(0).path("text").isTextual());
    }

    @Test
    void contextRequiresTokenPostAndJson() throws Exception {
        String request = contextRequest("s1", "vector", 0.0).toString();
        HttpResponse<String> noToken = send("POST", "/context", null, "application/json", request);
        assertEquals(401, noToken.statusCode());
        assertEquals("unauthorized", read(noToken).path("error_code").asText());

        HttpResponse<String> wrongToken = send("POST", "/context", "wrong", "application/json", request);
        assertEquals(401, wrongToken.statusCode());

        HttpResponse<String> get = send("GET", "/context", TOKEN, null, null);
        assertEquals(405, get.statusCode());
        assertEquals("POST", get.headers().firstValue("Allow").orElse(""));

        HttpResponse<String> noContentType = send("POST", "/context", TOKEN, null, request);
        assertEquals(415, noContentType.statusCode());

        HttpResponse<String> textPlain = send("POST", "/context", TOKEN, "text/plain", request);
        assertEquals(415, textPlain.statusCode());

        HttpResponse<String> nested = send("POST", "/context/extra", TOKEN, "application/json", request);
        assertEquals(404, nested.statusCode());
        assertEquals("route_not_found", read(nested).path("error_code").asText());
    }

    @Test
    void contextValidationIsStrictAndUsesRetrievalParams() throws Exception {
        assertInvalid(copyWithout("schema_version"));
        ObjectNode badSchema = contextRequest("s1", "vector", 0.0);
        badSchema.put("schema_version", 2);
        assertInvalid(badSchema);

        assertInvalid(copyWithout("query"));
        assertInvalid(withValue("query", ""));
        assertInvalid(withValue("query", " \n"));
        assertInvalid(withValue("query", "q".repeat(4001)));

        assertInvalid(withValue("index", "fixture"));
        assertInvalid(withValue("index", "S1"));
        assertInvalid(withValue("variant", "Vector"));
        assertInvalid(withValue("variant", " vector"));
        assertInvalid(withValue("variant", "dense"));

        assertInvalid(copyWithout("candidatePool"));
        assertInvalid(withValue("candidatePool", 0));
        assertInvalid(withValue("candidatePool", 201));
        assertInvalid(withValue("preTopK", 2.5));
        ObjectNode badOrder = contextRequest("s1", "vector", 0.0);
        badOrder.put("preTopK", 2);
        badOrder.put("postTopK", 5);
        assertInvalid(badOrder);
        assertInvalid(copyWithout("similarityThreshold"));
        assertInvalid(withValue("similarityThreshold", "0.3"));
        assertInvalid(withValue("similarityThreshold", 1.5));

        assertInvalid(copyWithout("include_text"));
        assertInvalid(withValue("include_text", false));
        assertInvalid(withValue("include_text", "true"));

        ObjectNode nonTextRewrite = contextRequest("s1", "vector-rewrite", 0.0);
        nonTextRewrite.put("rewritten_query", 42);
        assertInvalid(nonTextRewrite);
    }

    @Test
    void contextRejectsAllowedButNotOpenedIndex() throws Exception {
        try (RetrievalServer limited = new RetrievalServer(
                new MatrixService(List.of(opened.retrievers().get(0))), TOKEN)) {
            URI limitedBase = URI.create("http://127.0.0.1:" + limited.start());
            HttpResponse<String> response = send(limitedBase, "POST", "/context", TOKEN,
                    "application/json", contextRequest("s2", "vector", 0.0).toString());
            assertEquals(400, response.statusCode());
            assertEquals("index_unknown", read(response).path("error_code").asText());
        }
    }

    private JsonNode contextOk(ObjectNode request) throws Exception {
        HttpResponse<String> response = send("POST", "/context", TOKEN,
                "application/json", request.toString());
        assertEquals(200, response.statusCode(), "POST /context должен завершиться успешно");
        return read(response);
    }

    private void assertRewriteMissing(ObjectNode request) throws Exception {
        HttpResponse<String> response = send("POST", "/context", TOKEN,
                "application/json", request.toString());
        assertEquals(400, response.statusCode());
        JsonNode body = read(response);
        assertEquals("rewrite_missing", body.path("error_code").asText());
        assertFalse(body.has("hits"));
        assertFalse(body.has("query"));
        assertFalse(body.has("rewritten_query"));
    }

    private void assertInvalid(ObjectNode request) throws Exception {
        HttpResponse<String> response = send("POST", "/context", TOKEN,
                "application/json", request.toString());
        assertEquals(400, response.statusCode());
        assertEquals("invalid_request", read(response).path("error_code").asText());
    }

    private ObjectNode copyWithout(String field) {
        ObjectNode request = contextRequest("s1", "vector", 0.0);
        request.remove(field);
        return request;
    }

    private ObjectNode withValue(String field, String value) {
        return contextRequest("s1", "vector", 0.0).put(field, value);
    }

    private ObjectNode withValue(String field, int value) {
        return contextRequest("s1", "vector", 0.0).put(field, value);
    }

    private ObjectNode withValue(String field, double value) {
        return contextRequest("s1", "vector", 0.0).put(field, value);
    }

    private ObjectNode withValue(String field, boolean value) {
        return contextRequest("s1", "vector", 0.0).put(field, value);
    }

    private static ObjectNode contextRequest(String index, String variant, Double threshold) {
        ObjectNode request = Json.MAPPER.createObjectNode();
        request.put("schema_version", 1);
        request.put("query", SyntheticQuestions.S01_QUERY);
        request.put("index", index);
        request.put("variant", variant);
        request.put("candidatePool", PARAMS.candidatePool());
        request.put("preTopK", PARAMS.preTopK());
        request.put("postTopK", PARAMS.postTopK());
        if (threshold == null) {
            request.putNull("similarityThreshold");
        } else {
            request.put("similarityThreshold", threshold);
        }
        request.put("include_text", true);
        return request;
    }

    private void assertHitsMatchFixture(JsonNode body) {
        int expectedRank = 1;
        for (JsonNode hit : body.path("hits")) {
            assertEquals(expectedRank++, hit.path("rank").asInt());
            String chunkId = hit.path("chunk_id").asText();
            Chunk expected = chunks.get(chunkId);
            assertNotNull(expected, "выдача должна содержать только fixture chunk_id");
            assertEquals(expected.path(), hit.path("file").asText());
            assertEquals(expected.section(), hit.path("section").isNull()
                    ? null : hit.path("section").asText());
            assertEquals(expected.startLine() + "-" + expected.endLine(), hit.path("lines").asText());
            assertTrue(expected.text().equals(hit.path("text").asText()),
                    "text должен совпадать с выбранным fixture chunk");
            assertTrue(hit.path("scores").isObject());
            assertEquals(Set.of("rank", "chunk_id", "file", "section", "lines", "scores", "text"),
                    fieldNames(hit));
        }
    }

    private static Set<String> fieldNames(JsonNode node) {
        List<String> names = new ArrayList<>();
        for (Iterator<String> it = node.fieldNames(); it.hasNext();) {
            names.add(it.next());
        }
        return Set.copyOf(names);
    }

    private static List<String> chunkIds(JsonNode body) {
        List<String> ids = new ArrayList<>();
        for (JsonNode hit : body.path("hits")) {
            ids.add(hit.path("chunk_id").asText());
        }
        return ids;
    }

    private static void assertNoQueryFields(JsonNode node) {
        if (node.isObject()) {
            assertFalse(node.has("query"));
            assertFalse(node.has("rewritten_query"));
            node.elements().forEachRemaining(RetrievalServerContextTest::assertNoQueryFields);
        } else if (node.isArray()) {
            node.forEach(RetrievalServerContextTest::assertNoQueryFields);
        }
    }

    private static void assertNoTextField(JsonNode node) {
        if (node.isObject()) {
            assertFalse(node.has("text"));
            assertFalse(node.has("s_text"));
            node.elements().forEachRemaining(RetrievalServerContextTest::assertNoTextField);
        } else if (node.isArray()) {
            node.forEach(RetrievalServerContextTest::assertNoTextField);
        }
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
            builder.header(RetrievalServer.TOKEN_HEADER, token);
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
}
