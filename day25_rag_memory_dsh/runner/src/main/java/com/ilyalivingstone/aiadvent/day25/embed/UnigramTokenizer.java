package com.ilyalivingstone.aiadvent.day25.embed;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.text.Normalizer;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/**
 * Токенизатор SentencePiece Unigram (XLM-R / bge-m3) на чистой Java.
 *
 * <p>Читает штатный {@code tokenizer.json} модели: словарь Unigram,
 * {@code <s>}/{@code </s>} из post-processor, метапространство {@code ▁} и
 * Viterbi-сегментацию с штрафом за unknown. Перенесено из
 * {@code sufler-rc-robot} ({@code ru.a3lab.sufler.search.embed.UnigramTokenizer}).</p>
 *
 * <p>Нормализация приближена к оригиналу: NFKC + схлопывание пробелов
 * (precompiled_charsmap из tokenizer.json не применяется — на обычном тексте
 * разница в токенах незначительна).</p>
 */
public final class UnigramTokenizer {

    private static final char SPACE_MARK = '\u2581';
    private static final float UNK_PENALTY = -10.0f;

    private final Map<String, Integer> pieceToId;
    private final float[] scores;
    private final int unkId;
    private final int bosId;
    private final int eosId;
    private final int padId;

    // Компактный trie: рёбра отсортированы по ключу (node << 32 | codePoint).
    private final long[] edgeKeys;
    private final int[] edgeChild;
    private final int[] nodePiece;
    private final float[] nodeScore;
    private final int maxPieceLength;
    private Map<Integer, String> inverse;
    private float minScoreValue = Float.NaN;

    private UnigramTokenizer(Map<String, Integer> pieceToId, float[] scores, int unkId, int bosId, int eosId, int padId) {
        this.pieceToId = pieceToId;
        this.scores = scores;
        this.unkId = unkId;
        this.bosId = bosId;
        this.eosId = eosId;
        this.padId = padId;

        Map<Long, Integer> edges = new HashMap<>(Math.max(1024, pieceToId.size() * 4));
        List<Integer> nodePieceList = new ArrayList<>();
        List<Float> nodeScoreList = new ArrayList<>();
        nodePieceList.add(-1);
        nodeScoreList.add(0f);
        int maxLen = 1;
        for (Map.Entry<String, Integer> entry : pieceToId.entrySet()) {
            String piece = entry.getKey();
            int[] cps = piece.codePoints().toArray();
            int node = 0;
            for (int cp : cps) {
                long key = (((long) node) << 32) | (cp & 0xFFFFFFFFL);
                Integer child = edges.get(key);
                if (child == null) {
                    child = nodePieceList.size();
                    edges.put(key, child);
                    nodePieceList.add(-1);
                    nodeScoreList.add(0f);
                }
                node = child;
            }
            nodePieceList.set(node, entry.getValue());
            nodeScoreList.set(node, scores[entry.getValue()]);
            maxLen = Math.max(maxLen, cps.length);
        }
        this.maxPieceLength = maxLen;
        this.nodePiece = new int[nodePieceList.size()];
        for (int i = 0; i < nodePiece.length; i++) {
            nodePiece[i] = nodePieceList.get(i);
        }
        this.nodeScore = new float[nodeScoreList.size()];
        for (int i = 0; i < nodeScore.length; i++) {
            nodeScore[i] = nodeScoreList.get(i);
        }
        long[] keys = new long[edges.size()];
        int[] children = new int[edges.size()];
        long[] order = edges.keySet().stream().mapToLong(Long::longValue).sorted().toArray();
        for (int i = 0; i < order.length; i++) {
            keys[i] = order[i];
            children[i] = edges.get(order[i]);
        }
        this.edgeKeys = keys;
        this.edgeChild = children;
    }

    public int unkId() {
        return unkId;
    }

    public int bosId() {
        return bosId;
    }

    public int eosId() {
        return eosId;
    }

    public int padId() {
        return padId;
    }

    public int vocabSize() {
        return scores.length;
    }

    public static UnigramTokenizer load(Path tokenizerJson) throws IOException {
        ObjectMapper mapper = new ObjectMapper();
        try (var in = Files.newInputStream(tokenizerJson)) {
            JsonNode root = mapper.readTree(in);
            JsonNode model = root.path("model");
            if (!"Unigram".equals(model.path("type").asText())) {
                throw new IOException("ожидался Unigram-токенизатор, а в " + tokenizerJson
                        + " тип " + model.path("type").asText());
            }
            JsonNode vocab = model.path("vocab");
            Map<String, Integer> pieceToId = new HashMap<>(vocab.size() * 2);
            // id = позиция в vocab; scores — из пар [piece, score]
            float[] scores = new float[vocab.size()];
            for (int i = 0; i < vocab.size(); i++) {
                JsonNode entry = vocab.get(i);
                String piece;
                float score;
                if (entry.isArray()) {
                    piece = entry.get(0).asText();
                    score = (float) entry.get(1).asDouble();
                } else {
                    piece = entry.asText();
                    score = 0f;
                }
                pieceToId.put(piece, i);
                scores[i] = score;
            }
            int unkId = model.path("unk_id").asInt(3);
            JsonNode specials = root.path("post_processor").path("special_tokens");
            int bosId = firstId(specials, "<s>", 0);
            int eosId = firstId(specials, "</s>", 2);
            int padId = pieceToId.getOrDefault("<pad>", 1);
            return new UnigramTokenizer(pieceToId, scores, unkId, bosId, eosId, padId);
        }
    }

    private static int firstId(JsonNode specials, String token, int fallback) {
        JsonNode ids = specials.path(token).path("ids");
        return ids.isArray() && ids.size() > 0 ? ids.get(0).asInt(fallback) : fallback;
    }

    /** Токены без служебных {@code <s>/</s>} — удобно для тестов. */
    public List<String> tokenize(String text) {
        int[] ids = encode(text, Integer.MAX_VALUE, false);
        Map<Integer, String> pieces = inverse();
        List<String> out = new ArrayList<>(ids.length);
        for (int id : ids) {
            out.add(pieces.getOrDefault(id, "<unk>"));
        }
        return out;
    }

    private Map<Integer, String> inverse() {
        if (inverse == null) {
            Map<Integer, String> map = new HashMap<>(pieceToId.size() * 2);
            pieceToId.forEach((piece, id) -> map.put(id, piece));
            inverse = map;
        }
        return inverse;
    }

    /** Полный encode: {@code <s> ... </s>}, с обрезкой до {@code maxTokens}. */
    public int[] encode(String text, int maxTokens) {
        return encode(text, maxTokens, true);
    }

    public int[] encode(String text, int maxTokens, boolean addSpecials) {
        List<Integer> body = segment(normalize(text));
        int limit = maxTokens;
        if (addSpecials) {
            if (limit < 2) {
                throw new IllegalArgumentException("maxTokens должно быть >= 2");
            }
            int bodyLimit = limit - 2;
            int[] ids = new int[Math.min(body.size(), bodyLimit) + 2];
            ids[0] = bosId;
            for (int i = 0; i < ids.length - 2; i++) {
                ids[i + 1] = body.get(i);
            }
            ids[ids.length - 1] = eosId;
            return ids;
        }
        int[] ids = new int[Math.min(body.size(), limit)];
        for (int i = 0; i < ids.length; i++) {
            ids[i] = body.get(i);
        }
        return ids;
    }

    /**
     * Нормализация: NFKC, управляющие символы выкидываются, пробельные
     * последовательности сжимаются, пробелы становятся {@code ▁}.
     */
    static String normalize(String text) {
        String nfkc = Normalizer.normalize(text, Normalizer.Form.NFKC);
        StringBuilder sb = new StringBuilder(nfkc.length() + 1);
        boolean pendingSpace = false;
        for (int i = 0; i < nfkc.length(); ) {
            int cp = nfkc.codePointAt(i);
            i += Character.charCount(cp);
            if (cp == ' ' || cp == '\t' || cp == '\n' || cp == '\r' || cp == '\u00A0') {
                pendingSpace = sb.length() > 0;
                continue;
            }
            if (Character.isISOControl(cp)) {
                continue;
            }
            if (pendingSpace) {
                sb.append(SPACE_MARK);
                pendingSpace = false;
            }
            sb.appendCodePoint(cp);
        }
        if (sb.length() == 0) {
            return String.valueOf(SPACE_MARK);
        }
        if (sb.charAt(0) != SPACE_MARK) {
            sb.insert(0, SPACE_MARK);
        }
        return sb.toString();
    }

    /** Viterbi по словарю Unigram. */
    private List<Integer> segment(String normalized) {
        int[] cps = normalized.codePoints().toArray();
        int n = cps.length;
        float[] best = new float[n + 1];
        int[] prev = new int[n + 1];
        int[] bestPiece = new int[n + 1];
        java.util.Arrays.fill(best, Float.NEGATIVE_INFINITY);
        best[0] = 0f;
        for (int i = 0; i < n; i++) {
            if (best[i] == Float.NEGATIVE_INFINITY) {
                continue;
            }
            int node = 0;
            int maxJ = Math.min(n, i + maxPieceLength);
            for (int j = i; j < maxJ; j++) {
                int child = child(node, cps[j]);
                if (child < 0) {
                    break;
                }
                node = child;
                int piece = nodePiece[node];
                if (piece >= 0) {
                    float candidate = best[i] + nodeScore[node];
                    if (candidate > best[j + 1]) {
                        best[j + 1] = candidate;
                        prev[j + 1] = i;
                        bestPiece[j + 1] = piece;
                    }
                }
            }
            if (best[i + 1] == Float.NEGATIVE_INFINITY) {
                float candidate = best[i] + minScore() + UNK_PENALTY;
                best[i + 1] = candidate;
                prev[i + 1] = i;
                bestPiece[i + 1] = unkId;
            }
        }
        List<Integer> ids = new ArrayList<>();
        for (int pos = n; pos > 0; pos = prev[pos]) {
            ids.add(bestPiece[pos]);
        }
        java.util.Collections.reverse(ids);
        return ids;
    }

    private float minScore() {
        if (Float.isNaN(minScoreValue)) {
            float min = Float.MAX_VALUE;
            for (float score : scores) {
                if (score < min) {
                    min = score;
                }
            }
            minScoreValue = min;
        }
        return minScoreValue;
    }

    private int child(int node, int codePoint) {
        long key = (((long) node) << 32) | (codePoint & 0xFFFFFFFFL);
        int lo = 0;
        int hi = edgeKeys.length - 1;
        while (lo <= hi) {
            int mid = (lo + hi) >>> 1;
            long probe = edgeKeys[mid];
            if (probe < key) {
                lo = mid + 1;
            } else if (probe > key) {
                hi = mid - 1;
            } else {
                return edgeChild[mid];
            }
        }
        return -1;
    }
}
