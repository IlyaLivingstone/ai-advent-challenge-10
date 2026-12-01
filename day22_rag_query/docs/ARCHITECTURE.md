# Архитектура Day 22: первый RAG-запрос

Статус: реализовано и проверено 2026-12-01 (t2 retrieval, t3 LLM, t4
eval/report). Документ фиксирует решения, API, CLI и границы; фактические
результаты прогона — в [README.md](../README.md),
[reports/summary.md](../reports/summary.md) и
[reports/manual_review.md](../reports/manual_review.md).

## 1. Цель и границы

Day 22 отвечает на вопрос: **что даёт RAG по сравнению с той же моделью без
RAG на одном и том же приватном корпусе**. В одном прогоне для каждого из 10
контрольных вопросов выполняются два режима одной LLM:

- `no-rag` — только вопрос и нейтральная инструкция;
- `rag` — вопрос + top-k чанков из Lucene-индекса Day 21 с метаданными и
  требованием цитировать источники.

Измеряются retrieval (hit@k по gold chunk id + ручная содержательная
проверка), correctness по `required_facts` и ручному rubric, а ошибки
делятся на взаимоисключающие `retrieval_miss` / `generation_miss` /
`correct` / `none`. Полный оценочный контракт — в
[EVALUATION.md](EVALUATION.md).

**Что Day 22 не делает:**

- не повторяет сравнение chunking из Day 21 (S1 vs S2 — только короткий
  retrieval pilot для выбора основного индекса, п. 3);
- не переиндексирует корпус и не требует PDFBox/ingest;
- не использует LLM-as-judge как единственный вердикт;
- не выполняет live-запросы из тестов и не печатает секреты;
- не коммитит корпус, индексы, модель, raw prompts/answers и приватные цитаты.

## 2. Самостоятельность проекта

`day22_rag_query/` — отдельный Java 21/Maven-проект:

- `pom.xml` объявляет только внешние OSS-зависимости (Jackson, Lucene,
  ONNX Runtime, JUnit) и **не** зависит от `day21-document-indexing`;
- сборка, тесты и `run.sh` не вызывают Maven/`target/`/JAR соседнего проекта;
- нет donor JAR, `indexer.jar`, `sufler.jar`, `SUFLER_HOME`, `java -jar`;
- нужные классы Day 21 **копируются** в `src/main/java` с пакетом
  `com.ilyalivingstone.aiadvent.day22` и адаптацией импортов; происхождение
  перечислено в [NOTICE.md](../NOTICE.md);
- индекс Day 21 и модель bge-m3 — runtime-входы через `--index` /
  `RAG_INDEX_DIR` и `EMBEDDING_MODEL_PATH`, а не build-зависимости;
- offline-тесты не требуют ни индекса, ни модели, ни сети: используется
  синтетический Lucene-fixture и `HashingEmbedder`.

### Копируемые классы (минимальный набор)

| Пакет Day 22 | Класс Day 21 | Зачем |
|---|---|---|
| `model` | `Chunk` | модель чанка и валидация JSONL |
| `io` | `Sha256` | сверка `chunks.jsonl` с `index-meta.json` |
| `index` | `ChunkJsonlReader` | чтение `chunks.jsonl` |
| `index` | `IndexMeta` | `index-meta.json` |
| `index` | `IndexFiles` | имена файлов индекса |
| `index` | `Fields` | имена/веса Lucene-полей |
| `index` | `Analyzers` | те же анализаторы, что при индексации |
| `embed` | `Embedder` | интерфейс эмбеддера |
| `embed` | `OnnxBgeM3Embedder` | query embedding bge-m3 |
| `embed` | `UnigramTokenizer` | tokenizer.json |
| `embed` | `Vectors` | L2/cosine |
| `embed` | `HashingEmbedder` | offline-тесты, `hash-256` |

Не копируются: ingest/chunk/analysis/compare/CLI Day 21,
`LuceneIndexBuilder`, `IndexSnapshot`, `EmbeddingCache*`, `VectorExporter`,
`IndexVerifier`. Retrieval открывает Lucene напрямую и читает только нужные
stored-поля; кэш `vectors.bin` не требуется.

## 3. Выбор основного индекса: S1

Основной индекс — **S1 (structure-aware)**, `--index s1` →
`data/index-s1`. S2 остаётся переключаемым (`--index s2`) для проверки
работоспособности и как запасной вариант, но приёмочный эксперимент
выполняется на S1.

### Retrieval pilot (2026-12-01)

Метод: 10 вопросов из `questions.json`; query embedding — bge-m3 (та же
модель, что в Day 21, `maxTokens=512`, CLS+L2); ранжирование — косинус по
`data/index-*/vectors.jsonl`; top-5; gold — `required_chunk_ids` из
`questions.json`. Это **плотный** pilot, а не production hybrid; hybrid
BM25+kNN+RRF (п. 4.2) должен быть не хуже, но выбор индекса делается по этому
замеру и по структуре чанков.

| Индекс | Чанков | hit@1 | hit@3 | hit@5 | coverage@1 | coverage@3 | coverage@5 | MRR |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| **S1 structured** | 98 | 8/10 | 9/10 | 10/10 | **7/10** | **9/10** | **10/10** | 0.870 |
| S2 fixed | 99 | 8/10 | 10/10 | 10/10 | 2/10 | 7/10 | 7/10 | 0.883 |

`hit@k` — найден хотя бы один gold-чанк; `coverage@k` — в top-k попали все
`required_chunk_ids`. «Любой hit» у S2 даже чуть лучше по MRR, потому что
запрос легко совпадает с одним из перекрывающихся окон; но для RAG важен
именно `coverage`, а не «зацепили хоть один чанк». На S2 один факт часто
размазан на 2–4 окна: q05 required-ранги `[2, 11]`, q06 `[1, 15]`, q09
`[1, 3, 4, 6]`; при `top_k=5` три вопроса из десяти не получают всё
evidence. S1 даёт один структурный чанк на раздел/метод и coverage@5 =
10/10, поэтому выбран S1, несмотря на чуть более высокий MRR у S2.

Pilot выполнялся до t7-уточнения q07 gold: тогда у q07 был один required-чанк
(метод), позже добавлен второй (константы). Финальный hybrid-замер и
coverage@1=4/10 — в §14; pilot-числа выше не пересчитывались.

### Ограничения выбора

- S1 покрывает точными срезами 76.5% символов корпуса (AST-чанки без
  импортов/полей, мягкий лимит Markdown, synthetic BPMN-сводки). Поэтому все
  10 вопросов **проверены по исходникам и по S1-чанкам**: нужный факт лежит
  в gold-чанке. Вопросы, ответа на которые в S1 нет, в набор не включены.
- S1-сводка BPMN synthetic, но для q09 она содержит все условия шлюза; это
  допустимо, т.к. ответ проверяется по исходному BPMN.
- S2 не «плохой» и не сравнивается по качеству нарезки: он дороже по
  количеству evidence-чанков. Это не исследование chunking.

## 4. Компоненты и пакеты

Корневой пакет: `com.ilyalivingstone.aiadvent.day22`.

```
day22_rag_query/
├── pom.xml
├── NOTICE.md
├── questions.json                 # 10 контрольных вопросов (t1)
├── src/main/java/.../day22/
│   ├── Day22Cli.java              # единая точка входа (t2 создаёт skeleton)
│   ├── cli/                       # Args, Command, ExitCodes
│   ├── model/, io/, index/, embed/ # скопированные классы Day 21
│   ├── retrieval/                 # t2: SearchHit, HybridRetriever, RRF
│   ├── llm/                       # t3: LlmClient, DeepSeek, PromptBuilder, Fake
│   ├── eval/                      # t4: QuestionSet, ExperimentRunner, Metrics
│   └── report/                    # t4: SummaryWriter, Rubric
├── src/test/java/.../day22/       # offline JUnit
├── testdata/synthetic/            # безопасный fixture (t1)
├── tools/validate_questions.sh    # проверка questions.json (t1)
├── .mvn/maven.config              # project-local .m2-local (сам репозиторий ignored)
├── data/                          # GIT-IGNORED: индексы, raw evidence
├── reports/                       # summary/results/manual_review + raw/ (ignored)
└── docs/
```

### 4.1. Общие модели

`retrieval.SearchHit` — единственный контракт между retrieval и LLM. Поля
обязательны все, кроме `bm25Rank/bm25Score/vectorRank/vectorScore` (могут
быть `null`, если ветка не дала результата):

```java
package com.ilyalivingstone.aiadvent.day22.retrieval;

public record SearchHit(
        String chunkId,      // 16 hex, как в chunks.jsonl
        String source,       // readme|article|pdf|code
        String title,
        String file,         // относительный путь, как в chunks.jsonl
        String section,
        int startLine,
        int endLine,
        String text,         // приватный текст; в коммиты/логи не попадает
        boolean synthetic,
        Integer bm25Rank,    // 1-based или null
        Double bm25Score,
        Integer vectorRank,  // 1-based или null
        Double vectorScore,
        double rrfScore) {

    /** Совместимое с Day 21 представление диапазона строк. */
    public String lines() {
        return startLine + "-" + endLine;
    }
}
```

`retrieval.Retriever`:

```java
public interface Retriever extends AutoCloseable {
    /** top-k после RRF; никогда не null, порядок детерминирован. */
    java.util.List<SearchHit> retrieve(String query, int topK) throws RetrievalException;
    String indexId(); // "s1", "s2" или basename каталога
}
```

`HybridRetriever` реализует `Retriever` и владеет `DirectoryReader`,
`IndexSearcher`, `IndexMeta`, `Embedder`. Конструктор:
`HybridRetriever(Path indexDir, Embedder queryEmbedder, RetrievalConfig config)`.

`RetrievalConfig` (defaults): `topK=5`, `candidatePool=50`, `rrfK=60`,
`bm25=true`, `knn=true`, `verifyIntegrity=true`.

`retrieval.RetrievalException extends Exception` — отсутствующий/битый
индекс, нет модели, нет векторов, несовпадение dim.

`RetrievalResult(String query, String indexId, int topK, List<SearchHit> hits,
long durationMs)` — для evidence/CLI.

### 4.2. Гибридный retrieval (t2)

1. Открыть `indexDir` (Lucene 10.1.0), прочитать `index-meta.json` и
   `chunks.jsonl`; проверить:
   - `schemaVersion=1`, `dim>0`, `embedder` непустой;
   - `chunks == reader.maxDoc() ==` число строк `chunks.jsonl`;
   - SHA-256 `chunks.jsonl` совпадает с `meta.chunksSha256` (через
     `Sha256`);
   - размерность поля `Fields.VECTOR` (через `LeafReader.getFloatVectorValues`)
     равна `meta.dim`; если поля нет — понятная ошибка «в индексе нет векторов».
2. Query embedding: `Embedder.embed(query)`;
   `embedder.dim() == meta.dim`; для приёмочного прогона
   `meta.embedder="bge-m3"`, `normalize=l2`, `pooling=cls`.
3. BM25: `IndexSearcher.search(booleanQuery, candidatePool)` по
   `Fields.QUERY_FIELDS` с `Fields.QUERY_BOOSTS`; анализатор —
   `Analyzers.perField()`; пустой/пробельный запрос → `RetrievalException`.
   Запрос собирается `QueryBuilder` + `BoostQuery`; `lucene-queryparser` не
   подключён. Если он понадобится, зависимость добавляет только captain
   (pom принадлежит t1).
4. kNN: `KnnFloatVectorQuery(Fields.VECTOR, queryVector, candidatePool)`;
   similarity COSINE.
5. RRF: `score(d) = Σ 1/(60 + rank_i(d))` по двум спискам; объединить по
   `chunkId`; сортировка: `rrfScore desc`, затем `bm25Score desc`,
   `vectorScore desc`, `chunkId asc` (детерминированный tie-break); взять
   top-k.
6. Stored-поля: `s_chunk_id`, `s_source`, `s_title`, `s_file`, `s_section`,
   `s_start_line`, `s_end_line`, `s_text`, `s_synthetic`. Если документа нет
   в `chunks.jsonl` — ошибка целостности, не «тихо» пропускать.
7. `SearchHit.text` заполняется всегда (нужен prompt), но:
   - CLI `search` по умолчанию **не печатает** текст (только id/path/lines/
     scores); `--show-text` — локальный флаг;
   - `toString()` не включает текст;
   - логи/ошибки не содержат текст чанка.

Фильтры (не расширять без нужды): `--top-k` ограничен 1..20;
`--candidate-pool` ≥ topK; `--index` обязателен для live.

### 4.3. LLM-слой (t3)

```java
package com.ilyalivingstone.aiadvent.day22.llm;

public enum RagMode { NO_RAG, RAG }          // CLI: "no-rag" | "rag"

public record LlmRequest(
        RagMode mode,
        String questionId,   // nullable; eval передаёт q01…, ask — null
        String question,     // исходный вопрос (для fake/evidence)
        String model,
        String systemPrompt,
        String userPrompt,
        double temperature,
        int maxTokens,
        String promptSha256) { }

public record LlmResponse(
        String text,
        java.util.List<Integer> citedNumbers, // [n] в порядке появления, 1-based
        String model,
        long latencyMs,
        Integer promptTokens,
        Integer completionTokens,
        String finishReason) { }

public interface LlmClient extends AutoCloseable {
    LlmResponse complete(LlmRequest request) throws LlmException;
    String name(); // "deepseek-chat" / "fake"
}
```

- `DeepSeekClient` — JDK `HttpClient` + Jackson, без Spring.
- `FakeLlmClient` — читает `testdata/synthetic/llm/responses.jsonl`;
  ключ — `(question_id, mode)`, а если `question_id=null` (команда `ask`) —
  `(sha256(question), mode)`. Нет записи → `LlmException`, без выдуманного
  ответа. Используется только с `--llm fake`.
- `PromptBuilder.build(RagMode, question, List<SearchHit>, maxContextChars)`
  возвращает `Prompt(system, user, sha256)`.
- `LlmException` — транспорт/HTTP/формат; содержит status и безопасное
  сообщение без тела ответа и без заголовка Authorization.
- `Prompt(String system, String user, String sha256)` — результат
  `PromptBuilder`.

`PromptBuilder`:

- `NO_RAG`: system — нейтральная инструкция (отвечать по знаниям, честно
  говорить «не знаю», не выдумывать); user — только вопрос. Контекст не
  передаётся, `expected_answer`/`required_facts` не передаются никогда.
- `RAG`: system — «опирайся только на контекст; если контекста не хватает,
  скажи об этом; цитируй источники как [n]»; user — вопрос + нумерованный
  контекст. Каждый блок: `[n] file=... section=... chunk_id=... lines=...`
  и текст; без абсолютных путей. Лимит `maxContextChars` (default 6000)
  применяется детерминированно: блоки добавляются по порядку, пока
  помещаются; усечение внутри блока запрещено (лучше меньше чанков, чем
  обрывок); если не помещается первый блок — ошибка конфигурации.
- `promptSha256` = SHA-256 UTF-8 от `system + "\n\n" + user`.
- В prompt не попадают `expected_answer`, `required_facts`, gold ids,
  `locator`, результаты rubric.

### 4.4. Оценка и отчёты (t4)

Реализовано в пакетах `eval` и `report`; CLI добавляет команды
`eval`, `report`, `validate-questions`.

| Класс | Назначение |
|---|---|
| `eval.Question` / `eval.QuestionSet` | разбор и валидация `questions.json`/synthetic fixture, gold по ключу индекса |
| `eval.RetrievalMetrics` | `hit@1/3/5`, `coverage@1/3/5`, MRR по required-чанкам |
| `eval.ExperimentRunner` | один retrieval на вопрос + один LLM-вызов на режим, evidence, `--resume` |
| `eval.EvalEvidence` | raw `experiment.json`, `retrieval/<qid>.json`, `answers/<qid>-<mode>.json` |
| `eval.FixtureIndexBuilder` | offline hash-256 fixture-индекс из `chunks.jsonl` для `run.sh --offline` |
| `eval.QuestionValidator` | схема набора + gold/locator по локальному `chunks.jsonl` |
| `report.Rubric` | ручные вердикты, `facts_hit`, citations, rationale ≤ 200 символов |
| `report.ReportBuilder` | проверка взаимоисключающих категорий и запись `results.json`/`summary.md`/`manual_review.md` |

Порядок прогона:

1. `QuestionSet.requireGoldFor(indexKey)` — набор обязан иметь gold для
   выбранного индекса; иначе ошибка до открытия LLM.
2. Для каждого вопроса — retrieval один раз (`top-k` фиксируется до
   прогона; для приёмки `top-k=5`). `CachingRetriever` отдаёт те же hits
   `AskService` в режиме RAG, поэтому retrieval не повторяется.
3. Для каждого режима (`rag`, `no-rag`) — один LLM-вызов с одной моделью,
   `temperature=0`, одинаковым `top_k`; для `no-rag` hits не передаются.
4. Raw evidence — в git-ignored `data/raw/<out-dir>/`:
   `experiment.json` (параметры, счётчики), `retrieval/<qid>.json` (ранги,
   scores, gold ids), `answers/<qid>-<mode>.json` (prompt, answer, citations,
   usage, retrieved ids). Текст ответа/контекста есть только здесь.
5. `--resume` читает `answers/<qid>-<mode>.json`: успешный ответ (нет
   `error`, есть `answer`) не отправляется в LLM повторно; файл с `error`
   перезаписывается при повторе. Повторный прогон с `--resume` даёт
   `answers_written=0`.
6. Ошибка LLM сохраняется как `error` (kind/status/request-id) и не
   подменяется fake-ответом. Фатальные 401/403/404/CONFIG останавливают
   прогон, чтобы не делать 20 заведомо неуспешных вызовов; частичный
   evidence остаётся, CLI возвращает exit 4.
7. `report` не вызывает LLM. Он читает `experiment.json`,
   `retrieval/*.json`, `answers/*.json` (только для пересчёта citations и
   prompt evidence), `questions.json` и `reports/rubric.json`; приватный
   текст ответа/контекста в коммитируемые файлы не копируется. Перед
   записью проверяются инварианты категорий (см. EVALUATION.md §7) и
   отсутствие `sk-…`, `/Users/…`, `Authorization: Bearer` в отчётах.
8. `report` пересчитывает **prompt evidence** по фактическим блокам в
   `user_prompt`: `prompt_blocks`, `gold_in_prompt`, `required_in_prompt`,
   `all_required_in_prompt`, `required_missing_from_prompt` и агрегат
   `prompt_evidence_at_5`. Top-k и prompt — разные вещи: из-за
   `RAG_CONTEXT_CHARS` часть top-k может не дойти до prompt.
9. Citations пересчитываются из `answer` текущим `Citations.extract`, а не
   берутся из stored evidence. Для q07 после исправления parser это `[1,3]`
   при 3 prompt-блоках; stored mismatch фиксируется в
   `stored_citations_mismatch`, raw answer не меняется.
10. `factual_correct` (все `required_facts`, нет противоречий, citations
    валидны) отделён от строгой категории `correct_category` (нужен ещё
    coverage@5=1). `correct_without_required_gold_in_prompt` отмечает
    фактически верный ответ без всех required gold в prompt; это не значит
    «без evidence», если альтернативные prompt-чанки поддерживают факты.
11. `results.json` детерминирован (нет timestamp): повторный `report` на том
    же evidence даёт побайтно те же файлы; это проверяет
    `SyntheticEndToEndTest`.

Evidence не перезаписывается «на всякий случай»: при `--resume` уже
оплаченные пары сохраняются, а отчёт можно пересобирать сколько угодно раз.

## 5. Схема `questions.json`

```jsonc
{
  "schema_version": 1,
  "id": "day22-rag-query-gold-set-v1",
  "corpus": {
    "name": "rc-robot-day21",
    "chunk_path_base": "rc-robot/course-corpus",
    "manifest_sha256": "c950b38e...",
    "manifest_documents": 10,
    "note": "пути относительны корня корпуса"
  },
  "default_index": "s1",
  "indexes": {
    "s1": { "strategy": "structured", "chunks": 98, "embedder": "bge-m3", "dim": 1024 },
    "s2": { "strategy": "fixed", "chunks": 99, "embedder": "bge-m3", "dim": 1024 }
  },
  "questions": [
    {
      "id": "q01",
      "type": "readme_fact",
      "difficulty": "easy",
      "question": "…",
      "expected_answer": "…",          // безопасная paraphrase, не цитата
      "required_facts": ["…"],
      "answer_documents": ["README.md"],
      "locator": { "path": "README.md", "start_line": 25, "end_line": 29 },
      "gold": {
        "s1": { "chunk_ids": ["…"], "required_chunk_ids": ["…"] },
        "s2": { "chunk_ids": ["…"], "required_chunk_ids": ["…"] }
      },
      "source_check": "…"
    }
  ]
}
```

Инварианты (проверяются `tools/validate_questions.sh` и JUnit):

- ровно 10 вопросов, уникальные `id`;
- `required_facts` ≥ 1, `answer_documents` ≥ 1, `locator` задан;
- все пути относительные POSIX, без `..`, `raw/`, абсолютных путей;
- `chunk_ids` — 16 lowercase hex, `required_chunk_ids ⊆ chunk_ids`;
- для выбранного индекса gold-чанки существуют и пересекаются с `locator`;
- нет длинных цитат (> 700 символов в одном поле), секретов и абсолютных домашних путей;
- `expected_answer` — собственная формулировка; менять вопросы можно только
  через captain с повторной проверкой по исходнику и повторным pilot.

Gold-политика: `chunk_ids` — все чанки, содержащие evidence;
`required_chunk_ids` — минимальный набор, покрывающий все `required_facts`.
`hit@k` = любой required-чанк в top-k; `coverage@k` = все required в top-k.
Подробнее — EVALUATION.md.

## 6. CLI-контракт

Точка входа: `com.ilyalivingstone.aiadvent.day22.Day22Cli`.
Один общий `Args`-парсер; команды регистрируются в `Day22Cli`.

```bash
# 1) Retrieval без LLM (t2)
mvn -q exec:java -Dexec.args="search \
  --index s1 --query '…' --top-k 5 --embedder bge-m3 \
  --out data/raw/search-q01.json"

# 2) Один вопрос в одном режиме (t3)
mvn -q exec:java -Dexec.args="ask \
  --index s1 --mode rag --question '…' --top-k 5 --llm live \
  --out data/raw/ask-q01-rag.json"

# 3) Полный эксперимент: 10 вопросов × 2 режима (t4)
mvn -q exec:java -Dexec.args="eval \
  --questions questions.json --index s1 --index-key s1 --top-k 5 \
  --modes rag,no-rag --llm live \
  --out-dir data/raw/experiment-live-s1-k5 \
  --experiment-id 2026-12-01-live-s1-k5 --resume"

# 4) Только retrieval по всем 10 вопросам (t4)
mvn -q exec:java -Dexec.args="eval --questions questions.json --index s1 \
  --index-key s1 --top-k 5 --retrieval-only \
  --out-dir data/raw/retrieval-live-s1-k5"

# 5) Агрегаты и rubric (t4)
mvn -q exec:java -Dexec.args="report \
  --experiment data/raw/experiment-live-s1-k5 \
  --rubric reports/rubric.json --out reports"

# 6) Offline end-to-end: fixture-индекс + fake LLM (CI, t4)
./run.sh --offline

# 7) Проверка набора без Java и через Java
tools/validate_questions.sh --questions questions.json --expect 10 \
  --chunks data/index-s1/chunks.jsonl --index-key s1
mvn -q exec:java -Dexec.args="validate-questions --questions questions.json \
  --expect 10 --chunks data/index-s1/chunks.jsonl --index-key s1"
```

Общие опции:

| Опция | Default | Смысл |
|---|---|---|
| `--index s1 / s2 / PATH` | `RAG_INDEX_DIR`, иначе `data/index-s1` | каталог Lucene-индекса Day 21 |
| `--top-k N` | `5` | число чанков в prompt/retrieval |
| `--embedder bge-m3 / hash-256 / bm25` | `bge-m3` | `hash-256` только для fixture/offline |
| `--llm live / fake` | `live` для `ask`/`eval` | `fake` читает fixture-ответы |
| `--fake-responses FILE` | `testdata/synthetic/llm/responses.jsonl` | ответы FakeLlmClient |
| `--mode rag / no-rag` | — | обязателен для `ask` |
| `--index-key KEY` | `default_index` набора | ключ gold для `eval`/`report` |
| `--retrieval-only` | off | `eval` без LLM: только retrieval-метрики |
| `--model NAME` | `DEEPSEEK_MODEL`, иначе `deepseek-chat` | одна модель для обоих режимов |
| `--rubric FILE` | `reports/rubric.json` | вердикты для `report` |
| `--modes rag,no-rag` | `rag,no-rag` | для `eval` |
| `--out FILE` / `--out-dir DIR` | — | evidence (git-ignored) |
| `--experiment-id ID` | basename out-dir | id прогона; сверяется с rubric |
| `--resume` | off | не повторять успешные пары qid+mode |
| `--fixture-chunks FILE` | — | offline: построить hash-256 fixture-индекс |
| `--allow-fixture-index` | off | разрешить `hash-*` индекс (только тесты) |
| `--show-text` | off | локально печатать текст чанка (никогда в отчёт) |

`report` (t4): `report --experiment DIR --rubric FILE --out reports` — только
агрегаты, без новых LLM-вызовов.

Exit codes: `0` успех; `2` ошибка аргументов; `3` нет индекса/модели/ключа;
`4` LLM/HTTP после retries; `5` битые данные/JSONL/метаданные.
В `--llm fake` код `4` не используется.

`--index s1` / `--index s2` — алиас на `data/index-s1` / `data/index-s2`; явный путь важнее env.
Если индекс не найден, сообщение содержит команду копирования:
`cp -R ../day21_document_indexing/data/index-s1 data/index-s1` (путь —
пример, не зашит в код).

## 7. DeepSeek-compatible настройки по умолчанию

Один провайдер, OpenAI-совместимый endpoint. Дефолты:

| Переменная | Default | Примечание |
|---|---|---|
| `DEEPSEEK_API_KEY` | — | обязателен только для `--llm live`; в файлы/логи не попадает |
| `DEEPSEEK_BASE_URL` | `https://api.deepseek.com` | HTTP-клиент добавляет `/chat/completions`; base может оканчиваться на `/v1` |
| `DEEPSEEK_MODEL` | `deepseek-chat` | одна модель для обоих режимов |
| `DEEPSEEK_TEMPERATURE` | `0.0` | честное сравнение режимов |
| `DEEPSEEK_MAX_TOKENS` | `1024` | ответы короткие, факты проверяемы |
| `DEEPSEEK_TIMEOUT_SECONDS` | `60` | connect+read |
| `DEEPSEEK_MAX_RETRIES` | `2` | только 429/5xx/IOException/timeout |
| `RAG_CONTEXT_CHARS` | `6000` | лимит контекста RAG-prompt |

Правила безопасности:

- ключ читается только из env; CLI-флага `--api-key` нет;
- `Authorization`, тело ответа и prompt не логируются; при ошибке —
  status, тип ошибки, request-id (если есть);
- retry с экспоненциальной задержкой (1s, 2s) и ограничением; 400/401/403/
  404 не ретраятся;
- при отсутствии ключа live-команда падает с exit 3 и понятным сообщением,
  а не подменяет ответ;
- `--llm fake` полностью offline; никаких сетевых вызовов в тестах;
- raw prompt/response пишутся только в `data/raw/**` (git-ignored) и не
  попадают в `reports/`.

Запрос: `POST {base}/chat/completions`, JSON
`{model, messages:[{role:"system"},{role:"user"}], temperature, max_tokens,
stream:false}`. Ответ: `choices[0].message.content`,
`usage.prompt_tokens/completion_tokens`, `finish_reason`. Citations
извлекаются из текста регуляркой `\[(\d+)]`, дедуплицируются с сохранением
порядка; номера вне `1..hits.size()` считаются невалидными.

## 8. Offline-стратегия тестов

Никакой сети и модели в `mvn test`:

- **Synthetic fixture.** `testdata/synthetic/chunks.jsonl` (6 безопасных
  чанков), `index-meta.json` (`hash-256`, dim 256), 3 вопроса, fake-ответы
  и rubric. `SyntheticIndexFixture` (test scope) строит временный
  Lucene-индекс теми же `Fields`/`Analyzers` с `HashingEmbedder(256)`.
- **Retrieval-тесты:** BM25-only, kNN-only, RRF-слияние, top-k, метаданные,
  детерминированный tie-break, пустой/битый индекс, отсутствие векторов.
  Один и тот же запрос дважды → одинаковый порядок.
- **LLM-тесты:** `FakeLlmClient`; подмена `LlmTransport` для HTTP-тестов:
  200, 429→retry→200, timeout, 401 (без retry), redaction, отсутствие
  ключа, парсинг citations, лимит контекста, различие prompt NO_RAG/RAG,
  отсутствие expected_answer в prompt, детерминированный prompt SHA.
- **End-to-end:** fixture-индекс + fake LLM + 3 вопроса → вердикты
  `correct`, `generation_miss`, `none` и арифметика метрик совпадают с
  `rubric.json`.
- **ONNX:** тесты реальной bge-m3 включаются только при
  `EMBEDDING_MODEL_PATH` (JUnit `Assumptions.assumeTrue`), иначе skip.
- **Privacy-тесты:** отчёт не содержит текста чанков/ответов; `reports/`
  не содержит абсолютных домашних путей, `sk-...`, `Authorization`; `git check-ignore`
  покрывает `data/`, `reports/raw/`, `models/`, `.env*`.

CI-команды:

```bash
cd day22_rag_query
mvn -q test                       # offline, без модели и сети
tools/validate_questions.sh ...   # схема + gold по локальным chunks
```

`run.sh --offline` сете- и моделе-независим: `mvn test` → synthetic
fixture (hash-256 + fake LLM) → `report`; вердикты те же, что у
`SyntheticEndToEndTest`. `run.sh --live` — только вручную, с
`EMBEDDING_MODEL_PATH` и `DEEPSEEK_API_KEY` из env; он не входит в CI.
Ключ можно взять из локального store в командной оболочке
(`source ../day16_dsh/scripts/load-deepseek-key.sh`), но не копировать в
runtime и не печатать.

## 9. Сборка Maven

- Java 21 (`maven.compiler.release=21`), UTF-8 для source/reporting.
- Зависимости: Jackson 2.18.2, Lucene core/analysis-common 10.1.0,
  ONNX Runtime 1.20.0, JUnit 5.11.4 (test) — только Maven Central.
- `maven-surefire` с `useModulePath=false`; `maven-jar` mainClass
  `…day22.Day22Cli`; `exec-maven-plugin` для `mvn exec:java`.
- Нет `system`/`provided`-зависимостей, нет `localRepository` с чужими
  путями, нет абсолютных путей в `pom.xml`.
- В этой среде общий `~/.m2` недоступен на запись, поэтому
  `.mvn/maven.config` задаёт project-local репозиторий
  `-Dmaven.repo.local=.m2-local` (git-ignored). Это стандартный Maven-репозиторий
  с внешними зависимостями, а не build-зависимость от Day 21; при первом
  запуске он наполняется из Maven Central, после чего сборка идёт offline.
  Maven нужно запускать из корня `day22_rag_query` (как и в Day 21), иначе
  относительный `.m2-local` разрешится не туда.
- `mvn test` на пустом `src/test` проходит; после t2/t3/t4 — все тесты
  зелёные без модели.

## 10. Поток данных

```
questions.json ──► eval.QuestionSet
                         │
                         ▼
              ┌── retrieval (S1) ──► SearchHit[5] ──► evidence
              │        │
              │        └── prompt (RAG): [n] file/section/chunk_id + text
              │                         │
              │                         ▼
              │                    LlmClient (одна модель, temp=0)
              │                         │
              ▼                         ▼
         no-rag prompt ──────────► LlmResponse
                                        │
                                        ▼
                         data/raw/ (prompt, answer, usage, hits)
                                        │
                              ручной rubric + метрики
                                        │
                                        ▼
              reports/summary.md, results.json, manual_review.md
```

## 11. Владение файлами и порядок слияния

| Задача | Владеет | Не трогает |
|---|---|---|
| t1 (набор и контракт) | `docs/**`, `questions.json`, `testdata/synthetic/**`, `tools/validate_questions.sh`, `pom.xml`, `NOTICE.md`, `.gitignore` | Java-код retrieval/LLM/eval |
| t2 | `retrieval/**`, копии `model/io/index/embed`, `cli/SearchCommand`, `Day22Cli` skeleton, retrieval-тесты, test fixture builder | `llm/**`, `eval/**`, `questions.json`, `docs/**` |
| t3 | `llm/**`, `cli/AskCommand`, prompt/fake/HTTP, LLM-тесты | `retrieval/**`, `eval/**`, `questions.json` |
| t4 | `eval/**`, `report/**`, `cli/EvalCommand`, `cli/ValidateQuestionsCommand`, `run.sh`, `README.md`, `VIDEO_SCRIPT.md`, `reports/**` | `retrieval/**`, `llm/**`, `questions.json` |

Общие точки: `Day22Cli` (t2 создаёт dispatch; t3 и t4 добавляют по одной
строке регистрации, не переписывая чужое), `pom.xml` (менять только через
captain), `questions.json` (менять только через captain + повторная
валидация). Коммиты не делает никто; git-история — за капитаном.

## 12. Риски и меры

| Риск | Мера |
|---|---|
| Модель bge-m3 ≈2.7 ГБ отсутствует | `EMBEDDING_MODEL_PATH` обязателен только для live; offline — `hash-256`; понятная ошибка |
| Индекс Day 21 не скопирован в `data/` | `--index` путь; сообщение с командой копирования; README |
| `~/.m2` read-only / нет сети | локальный `.m2-local` как опция; после первой сборки offline |
| Приватный текст утечёт в отчёт/лог | текст только в `data/raw/**`; CLI без `--show-text` не печатает; privacy-тесты |
| Нет `DEEPSEEK_API_KEY` | live падает с exit 3; fake для CI; не подделывать ответы |
| S1 не покрывает 23.5% символов | все 10 фактов проверены в S1 gold; ограничение описано |
| Субъективность rubric | явные `required_facts`, ручной rubric + pre-check, без LLM-as-judge |
| Модель недетерминирована при temp=0 | один прогон на пару; вердикт по фактам, а не по формулировке; raw сохраняется |
| t2/t3 параллельно ломают сборку | контракт SearchHit/CLI в этом документе; общие файлы — только через captain |
| Длинный prompt > контекст | `RAG_CONTEXT_CHARS=6000`, детерминированное отбрасывание чанков, не обрезка |

## 13. Критерии готовности зависимых задач

t2: `mvn test` зелёный; `search --index s1 --query …` возвращает 5
детерминированных hit'ов с метаданными; на 10 gold-вопросах hit@5 ≥ 9/10
(ориентир pilot 10/10); нет зависимости от Day 21; NOTICE заполнен.

t3: оба режима собирают разные prompt'ы; `expected_answer` не попадает в
prompt; `ask --mode rag` / `ask --mode no-rag` с `--llm fake` работает offline; live-клиент
не логирует секрет; тесты retry/timeout/redaction зелёные.

t4: `mvn test` + synthetic e2e зелёные; реальный прогон 10×2 с одной
моделью/температурой/top-k; hit@k, correctness, `retrieval_miss` /
`generation_miss` / `none` посчитаны по EVALUATION.md; отчёты без
приватного текста; README/VIDEO_SCRIPT обновлены. **Выполнено 2026-12-01:**
120 тестов (0 failures, 1 skip без модели), live-прогон 10×2 без ошибок API,
отчёты в `reports/`, фактические числа — §14.

## 14. Фактический прогон 2026-12-01

Один прогон: S1 (98 чанков, bge-m3 1024), `top-k=5`, BM25 + kNN + RRF
(k=60, pool 50), `deepseek-chat` (провайдер вернул `deepseek-flash`),
`temperature=0`, `max_tokens=1024`, `RAG_CONTEXT_CHARS=6000`; 10 вопросов ×
2 режима = 20 ответов, 0 ошибок API. Evidence —
`data/raw/experiment-live-s1-k5/` (git-ignored), отчёты —
[reports/](../reports/).

| Метрика | Значение |
|---|---|
| hit@1 / hit@3 / hit@5 | 6/10 / 8/10 / 9/10 |
| coverage@1 / @3 / @5 | 4/10 / 8/10 / 9/10 |
| MRR | 0.725 |
| manual_hit@5 | yes 10/10 (gold-gap q06) |
| prompt_evidence@5 | 8/10 (q04, q06: required gold не в prompt) |
| RAG factual_correct / partial / incorrect / none | 6 / 4 / 0 / 0 |
| RAG retrieval_miss / generation_miss / strict correct_category | 1 / 4 / 5 |
| RAG correct_without_required_gold_in_prompt / citations_valid | 2 / 10 из 10 |
| no-RAG factual_correct / partial / incorrect / none | 0 / 1 / 0 / 9 |
| delta factual_correct (RAG − no-RAG), rag_only | +6, 6 |

`factual_correct` и `strict correct_category` — разные числа: q06 фактически
верен, но required-чанк вне top-5, поэтому строгая категория —
`retrieval_miss`; `correct_without_required_gold_in_prompt` отмечает q04 и
q06, где required gold не дошли до prompt, но ответ поддержан
альтернативным контекстом (q04 — rank2, q06 — top-5 rank4).

Разбор: q06 — единственный retrieval miss по required-чанку (при
диагностическом `top-k=6` он rank 6; в top-5 его нет). При этом в top-5
rank4 и блоках 1–3 prompt есть те же ограничения, поэтому ручная проверка
даёт `manual_hit=yes` и `gold_gap=q06`, но строгая категория остаётся
`retrieval_miss`, а RAG-ответ получает
`correct_without_required_gold_in_prompt=true`. q07 S1 gold после t5/t7
расширен до `d061ec4d851d012b` + `4c904a1ec4c957a8` (ranks 1 и 3): второй
чанк содержит константы, исходный required сохранён, `required_facts` не
менялись; coverage@1 поэтому 4/10, а hit@5/MRR не подгонялись. После
исправления parser citations q07 `[1,3]` валидны (10/10), но f2 не
засчитан — не названы RC/A3 и `yyyyMMdd`; поэтому `partial` /
`generation_miss` из-за неполноты фактов, а не citations. Stored citations
в raw evidence остаются `[1,3,0,2]`; отчёт пересчитывает их из answer. q08, q09, q10 — `partial` (`generation_miss`): не
названы соответственно `S3Exception`, delegate-имена
`sftpInbound*Process`, журнал `transport.transport_journal`. no-RAG: 9
отказов (`none`) и один `partial` (q06, общие соображения без выборочного
индекса). В prompt q04/q05/q06/q07 вошло меньше 5 блоков (2/2/3/3) из-за
лимита 6000 символов; prompt evidence@5=8/10, при этом retrieval-метрики
считаются по top-5.

Полные вердикты и rationale — [reports/manual_review.md](../reports/manual_review.md);
машинные числа — [reports/results.json](../reports/results.json).
