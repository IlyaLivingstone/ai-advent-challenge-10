package com.ilyalivingstone.aiadvent.day22.llm;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;

/**
 * Offline client backed by a JSONL fixture. Lookup key is
 * {@code (question_id, mode)}; for the ad-hoc {@code ask} command (no question
 * id) the SHA-256 of the question text is used instead.
 *
 * <p>There is no fallback answer: a missing fixture entry is an error, so a
 * test or offline run never silently invents a model response.</p>
 */
public final class FakeLlmClient implements LlmClient {

    public static final String NAME = "fake";

    private static final ObjectMapper MAPPER = new ObjectMapper();

    private final Map<String, FixtureResponse> responses;

    public FakeLlmClient(Path responsesJsonl) throws IOException {
        this.responses = load(responsesJsonl);
    }

    private static Map<String, FixtureResponse> load(Path path) throws IOException {
        Objects.requireNonNull(path, "responsesJsonl");
        List<String> lines = Files.readAllLines(path, StandardCharsets.UTF_8);
        Map<String, FixtureResponse> map = new LinkedHashMap<>();
        int lineNumber = 0;
        for (String line : lines) {
            lineNumber++;
            String trimmed = line.trim();
            if (trimmed.isEmpty() || trimmed.startsWith("#")) {
                continue;
            }
            JsonNode node;
            try {
                node = MAPPER.readTree(trimmed);
            } catch (IOException e) {
                throw new IOException("invalid fake-response JSONL at line " + lineNumber, e);
            }
            String questionId = textOrNull(node.path("question_id"));
            String questionSha = textOrNull(node.path("question_sha256"));
            String modeValue = textOrNull(node.path("mode"));
            if (modeValue == null) {
                throw new IOException("fake-response line " + lineNumber + " has no mode");
            }
            RagMode mode;
            try {
                mode = RagMode.parse(modeValue);
            } catch (IllegalArgumentException e) {
                throw new IOException("fake-response line " + lineNumber + " has invalid mode", e);
            }
            if (questionId == null && questionSha == null) {
                throw new IOException("fake-response line " + lineNumber
                        + " needs question_id or question_sha256");
            }
            JsonNode answerNode = node.path("answer");
            if (!answerNode.isTextual()) {
                throw new IOException("fake-response line " + lineNumber + " has no textual answer");
            }
            List<Integer> citations = new ArrayList<>();
            JsonNode citationsNode = node.path("citations");
            if (citationsNode.isArray()) {
                for (JsonNode citation : citationsNode) {
                    if (!citation.isIntegralNumber()) {
                        throw new IOException("fake-response line " + lineNumber
                                + " has a non-integer citation");
                    }
                    citations.add(citation.asInt());
                }
            }
            String finishReason = textOrNull(node.path("finish_reason"));
            FixtureResponse response = new FixtureResponse(
                    questionId, questionSha, mode, answerNode.asText(), List.copyOf(citations), finishReason);
            String key = key(questionId, questionSha, mode);
            if (map.putIfAbsent(key, response) != null) {
                throw new IOException("duplicate fake response for " + key);
            }
        }
        return Map.copyOf(map);
    }

    private static String key(String questionId, String questionSha, RagMode mode) {
        if (questionId != null) {
            return "id:" + questionId + "|" + mode.cliValue();
        }
        return "sha:" + questionSha + "|" + mode.cliValue();
    }

    @Override
    public LlmResponse complete(LlmRequest request) throws LlmException {
        Objects.requireNonNull(request, "request");
        RagMode mode = request.mode();
        FixtureResponse fixture;
        if (request.questionId() != null) {
            fixture = responses.get("id:" + request.questionId() + "|" + mode.cliValue());
            if (fixture == null) {
                String sha = Hashes.sha256Hex(request.question());
                fixture = responses.get("sha:" + sha + "|" + mode.cliValue());
            }
        } else {
            String sha = Hashes.sha256Hex(request.question());
            fixture = responses.get("sha:" + sha + "|" + mode.cliValue());
        }
        if (fixture == null) {
            String reference = request.questionId() != null
                    ? "question_id=" + request.questionId()
                    : "question_sha256=" + Hashes.sha256Hex(request.question());
            throw new LlmException(LlmException.Kind.RESPONSE, 0, null,
                    "FakeLlmClient has no " + mode.cliValue() + " response for " + reference
                            + " (check --fake-responses)");
        }
        List<Integer> citations = fixture.citations().isEmpty()
                ? Citations.extract(fixture.answer())
                : fixture.citations();
        return new LlmResponse(fixture.answer(), citations, NAME, 0L, null, null, fixture.finishReason());
    }

    @Override
    public String name() {
        return NAME;
    }

    /** Number of loaded fixture entries (diagnostics only). */
    public int size() {
        return responses.size();
    }

    private static String textOrNull(JsonNode node) {
        return node != null && node.isTextual() && !node.asText().isBlank() ? node.asText() : null;
    }

    private record FixtureResponse(
            String questionId,
            String questionSha256,
            RagMode mode,
            String answer,
            List<Integer> citations,
            String finishReason) {
    }
}
