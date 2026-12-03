# Day 23 — Java retrieval runner

Self-contained retrieval layer for Day 23 «Реранкинг и фильтрация». It does
**not** import or run anything from `day22_rag_query_dsh` / `day22_rag_query`:
the support classes for the Day 21 Lucene index (`index`, `embed`, `model`,
`io`) are copied into `src/main/java` and renamed to `…aiadvent.day23`.

The runner is retrieval-only: no LLM, no network calls, no answer generation.
Query rewrite is performed by the DSH Host (`ctx.llm`) and arrives as the
`rewritten_queries` map; Java only retrieves by that effective query.

## Layout

```text
runner/
  questions.json                 fixed Day 22 gold set (10 questions, s1+s2), not edited
  testdata/synthetic/            safe offline fixture (chunks, meta, questions)
  src/main/java/.../day23/
    Day23Cli.java                serve | search | batch
    retrieval/                   variants, params, kNN/BM25/RRF, filter+rerank
    eval/                        hit/coverage/noise/MRR and aggregates
    matrix/                      batch parser, matrix service, index info
    server/                      loopback HTTP service + JSON serializers
    index|embed|model|io/        copied Day 21 Lucene support classes
  src/test/java/.../day23/       offline tests on temp synthetic Lucene index
```

## Build and offline tests

```bash
cd day23_rag_rerank_dsh/runner
mvn test
```

Tests build a temporary Lucene index from `testdata/synthetic/chunks.jsonl`
with `hash-256` (`--allow-fixture-index`) and need **no** bge-m3, network or
DeepSeek API.

`.mvn/maven.config` points Maven at the project-local, git-ignored
`runner/.m2-local`. The first online `mvn test` populates it once; after that
the suite runs fully offline:

```bash
mvn test       # first run: resolve Maven dependencies into runner/.m2-local
mvn -o test    # offline repeat
```

The project has no dependency on Day 22: `runner/.m2-local` is a normal Maven
cache created by Maven, never copied from another project and never committed.

## Persistent service

```bash
export RERANK_INDEX_DIR_S1="../../day21_document_indexing/data/index-s1"
export RERANK_INDEX_DIR_S2="../../day21_document_indexing/data/index-s2"
export EMBEDDING_MODEL_PATH="$HOME/project/sufler-rc-robot/models/bge-m3"

mvn -q exec:java -Dexec.args="serve --index s1 --index s2 --port 0 --token <64-hex>"
```

The process loads Lucene indexes and bge-m3 once, prints exactly one ready
line and serves loopback until SIGTERM/SIGINT:

```text
RERANK_SERVICE_READY {"port":51234,"indexes":[{"id":"s1","strategy":"structured","chunks":98,"embedder":"bge-m3","dim":1024,"normalize":"l2"}],"score_semantics":"lucene-cosine"}
```

`--index` is repeatable and accepts `s1`, `s2` or a path. `s1`/`s2` resolve via
`RERANK_INDEX_DIR_S1`/`RERANK_INDEX_DIR_S2`, otherwise `<project>/data/index-s1|2`
(when Maven runs with `cwd=runner/`, the project root is the parent of
`runner/`). A path's id is the directory basename (`index-s1` → `s1`,
`index-s2` → `s2`); the Host normally passes absolute paths via env.

Offline service for tests/diagnostics (synthetic fixture built separately):

```bash
mvn -q exec:java -Dexec.args="serve --index /tmp/fixture --port 0 \
  --token 0123456789abcdef --embedder hash-256 --allow-fixture-index"
```

Token header: `X-Rerank-Token`. The server binds `127.0.0.1` only.

## HTTP API (Java, snake_case, `schema_version: 1`)

### `GET /health` (no token)

```json
{"ok":true,"schema_version":1,"service":"day23-rerank-retrieval",
 "score_semantics":"lucene-cosine",
 "indexes":[{"id":"s1","strategy":"structured","chunks":98,"embedder":"bge-m3","dim":1024,"normalize":"l2"}],
 "variants":["vector","vector-filter-rerank","hybrid-bm25","vector-rewrite"]}
```

### `POST /search` (token; pipeline `vector`, diagnostics)

```json
{"query":"…","index":"s1","top_k":5,"similarity_threshold":0.35}
```

`top_k` is 1..20 (default 5), `similarity_threshold` is optional (0..1 or
`null`). The response contains ranked hits with `chunk_id`, `file`, `section`,
`lines`, `vector_score`, `vector_similarity`, `bm25_rank`, `bm25_score`,
`rrf_score`, `rerank_score`, `passes_threshold`. Chunk text and title are never
returned.

### `POST /batch` (token; 10 questions × variants × indexes)

Request schema is exactly contract §9.2: `schema_version`, `questions[]`
(`id`, `query`, `gold.<index>.chunk_ids|required_chunk_ids`), `indexes`,
`variants`, `params`, optional `rewritten_queries`. Limits: 1..10 questions,
body ≤ 1 MiB, `candidatePool` 1..200, `preTopK`/`postTopK` 1..20,
`postTopK ≤ preTopK ≤ candidatePool`, `rrfK=60` fixed, threshold `[0,1]|null`.

Response:

```json
{"ok":true,"schema_version":1,"generated_at":"…",
 "params":{"candidatePool":50,"preTopK":10,"postTopK":5,"similarityThreshold":0.35,"rrfK":60},
 "indexes":[{"id":"s1","strategy":"structured","chunks":98}],
 "items":[{"question_id":"q01","index":"s1","variant":"vector-filter-rerank",
   "status":"ok","error_code":null,"rewritten":false,"query_hash":"…",
   "params":{…},"returned":[{"rank":1,"chunk_id":"…","vector_similarity":0.61,
     "vector_score":0.805,"bm25_rank":null,"bm25_score":null,"rrf_score":null,
     "rerank_score":0.72,"passes_threshold":true,"file":"…","section":"…","lines":"1-3"}],
   "required_ranks":[1],"first_required_rank":1,
   "hit_at_1":true,"hit_at_3":true,"hit_at_5":true,"hit_at_post_top_k":true,
   "coverage_at_1":true,"coverage_at_3":true,"coverage_at_5":true,"coverage_at_post_top_k":true,
   "noise_count":0,"noise_ratio":0.0,"filtered_out":2,"mrr_contribution":1.0,
   "duration_ms":12}],
 "aggregates":[{"variant":"vector-filter-rerank","index":"s1","strategy":"structured",
   "planned":10,"evaluated":10,"errors":0,"hit_at_post_top_k":10,
   "coverage_at_post_top_k":9,"mrr_sum":7.42,"mrr":0.742,
   "noise_count_total":18,"noise_ratio_mean":0.36,
   "returned_total":50,"returned_mean":5.0,
   "filtered_out_total":21,"filtered_out_mean":2.1,"duration_ms_total":120}]}
```

* `items` order: requested questions → indexes (`s1`, then `s2`, then other
  ids) → canonical variant order.
* `rewrite_missing` is per item: `status:"error"`, no metrics, aggregate
  `errors` grows, element is excluded from `evaluated`.
* `query_hash` is SHA-256 of the effective query, first 12 hex. Raw queries and
  rewritten queries are never returned or persisted.
* Aggregates carry `mrr_sum`, `returned_total`, `filtered_out_total` so the
  Host can merge batch chunks exactly; means are recomputed from `evaluated`.
* `vector_similarity = 2 * Lucene cosine score − 1` (6 decimal places); the
  threshold is compared to this rounded value, not to the raw score.
* A successful batch can contain item errors (HTTP 200). Batch-level errors:
  `400 invalid_request`, `401 unauthorized`, `409 unsupported_index_similarity`
  (index `normalize != l2`), `413 body_too_large`, `415 unsupported_media_type`,
  `404 route_not_found`, `405 method_not_allowed`.

Error body:

```json
{"ok":false,"schema_version":1,
 "error":{"code":"invalid_request","message":"…"},
 "error_code":"invalid_request","message":"…"}
```

The nested `error` object is canonical; `error_code`/`message` are flat
conveniences for clients.

## Variant semantics

| id | effective query | stage between `preTopK` and `postTopK` |
|---|---|---|
| `vector` | original | none; first `postTopK` kNN candidates |
| `vector-filter-rerank` | original | threshold filter on `vector_similarity`, then heuristic rerank |
| `hybrid-bm25` | original | none; BM25+kNN RRF (`1/(60+rank)`) already done |
| `vector-rewrite` | `rewritten_queries[id]` | none; same kNN pipeline as `vector` |

* `vector`, `hybrid-bm25`, `vector-rewrite` ignore `preTopK` and return the
  first `postTopK` candidates of stage 1.
* `vector-filter-rerank` sees exactly `preTopK` candidates; if all are filtered
  out it returns an empty list (no fallback).
* Rerank (no model, no BM25, no gold):
  `0.5*termCoverage + 0.3*max(0, vector_similarity) + 0.2*titleCoverage`,
  tokens from the same `CodeAnalyzer` as BM25, length ≥ 2, rounded to 6;
  order `rerankScore desc → vector_similarity desc → chunkId asc`.
* Hybrid does **not** apply threshold or rerank; order `rrfScore desc →
  bm25Score desc → vectorScore desc → chunkId asc`.
* Metrics: required-gold hit/coverage @1/@3/@5/@postTopK, `noiseCount` vs the
  full per-index `chunk_ids`, `noiseRatio`, first required rank, MRR.

## CLI helpers

```bash
# diagnostic search (prints the /search JSON, no text)
mvn -q exec:java -Dexec.args="search --index s1 --query '…' --top-k 5"

# run a matrix from a JSON file (same shape as POST /batch), no HTTP
mvn -q exec:java -Dexec.args="batch --request /tmp/batch.json --index s1 --index s2 --out /tmp/result.json"
```

## Secrets and Git

`target/`, `.m2-local/`, indexes, `data/`, logs and raw evidence are ignored by
`runner/.gitignore`. No credentials, model files or chunk texts are part of
this directory. Commit/push are performed only by the captain.
