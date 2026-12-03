# Day 23 — контракт «Реранкинг и фильтрация»

Статус: **зафиксирован** (t1). Версия контракта: `1`.
Источник истины для retrieval (Java), панели/Host (JS) и проверки (evaluator).
Изменения контракта — только через капитана команды и с отметкой в разделе 15.

## 1. Назначение и границы

Day 23 — **retrieval-only** эксперимент: сравниваем не ответы модели, а то,
какие чанки попадают в контекст при разных стратегиях поиска и фильтрации.
Генерации ответов, judge'а и chat-сессий в Day 23 нет.

Новый проект `day23_rag_rerank_dsh`:

- отдельное DSH-приложение (профиль `rerank-lab`, вкладка **Rerank Lab** в
  правой панели), скопированное из `day22_rag_query_dsh` **на уровне исходников**;
- не зависит от `day22_rag_query` и `day22_rag_query_dsh` во время работы:
  Java-код, `pom.xml`, `questions.json`, профиль и бандлы копируются внутрь
  нового проекта; ссылок на каталоги day22 в коде нет;
- `day22_rag_query_dsh` и остальные существующие проекты **только читаются**,
  не изменяются;
- runtime/private data (`.dsh-home`, `data/`, модели, credentials, сырые
  prompt'ы/ответы, `target/`, Maven-кэш) в Git не попадают.

Что именно копируется и переименовывается:

| Day 22 | Day 23 |
|---|---|
| профиль `rag-lab` | профиль `rerank-lab`, пакет `dsh-profile-rerank-lab` |
| пакет `@ilyalivingstone/dsh-rag-lab` | `@ilyalivingstone/dsh-rerank-lab` |
| Java пакет `...aiadvent.day22` | `...aiadvent.day23`, артефакт `day23-rag-rerank` |
| API `/rag-lab/api` | `/rerank-lab/api` |
| порт Web GUI `3082` | `3084` (переопределяется `PORT`) |
| `RAG_*` env | `RERANK_*` env (см. 3.3) |

Из day22 **не переносится** то, что не нужно Day 23: chat-runner, два
agent-preset'а, `rag_search` tool, judge, генерация ответов, `AskService`,
prompt builder, отчёты по ответам. Java-часть Day 23 — это retrieval и матрица,
а не LLM-пайплайн.

## 2. Git: что коммитится, что нет

Коммитить **разрешено** (и это ожидается):

- `docs/day23-contract.md`, `docs/verification.md`, `docs/c4/*` (если появятся);
- `README.md`, `package.json`, `pnpm-workspace.yaml`, `scripts/`, `apps/`,
  `packages/**/src`, `packages/**/test`;
- `runner/pom.xml`, `runner/src/**`, `runner/testdata/synthetic/**`,
  `runner/questions.json` — фиксированный gold-набор Day 22 (в нём нет текста
  чанков корпуса, только вопросы/ожидания и chunk id);
- `reports/day23-comparison.md`, `reports/day23-results.json` — **только
  агрегаты, chunk id, коды ошибок**; без текста чанков, expected answer и
  переформулированных запросов.

Коммитить **запрещено**:

- `.dsh-home/`, `data/`, `node_modules/`, `runner/target/`, `runner/.m2-local/`,
  любой Maven-кэш, `*.log`, `.env*`, credentials;
- модели (`*.onnx`, каталог bge-m3), индексы, `vectors.bin`, `chunks.jsonl`
  корпуса;
- сырые prompt'ы, сырые ответы модели, переформулированные запросы, тексты
  чанков, приватный текст корпуса;
- любые изменения в `day22_rag_query_dsh` и других проектах.

`.gitignore` нового проекта обязателен и должен покрывать минимум:
`.dsh-home/`, `data/`, `node_modules/`, `dist/`, `runner/target/`,
`runner/.m2-local/`, `.m2-local/`, `*.log`, `.env`, `.env.*`, `.DS_Store`.

`git commit` и `git push` в рамках Day 23 **не выполнять**.

## 3. Архитектура и константы

### 3.1 Компоненты

```text
DSH Web GUI (:3084, изолированный DSH_HOME=.dsh-home)
  └─ DSH Host plugin @ilyalivingstone/dsh-rerank-lab
       ├─ loopback HTTP API  /rerank-lab/api/*        (Node, webServer)
       ├─ RunStore/агрегатор                          (Node, память + summary)
       ├─ RewriteService (ctx.llm, только V4)          (Node, deepseek-flash, t=0)
       └─ RetrievalServiceClient
            └─ один тёплый Java-процесс (loopback, эфемерный порт, token)
                 ├─ GET  /health
                 ├─ POST /search   (диагностика, V1-пайплайн)
                 └─ POST /batch    (матрица вопросов × вариантов × индексов)
  └─ правая панель «Rerank Lab» (client bundle: controls + live статистика)
```

Панель **не создаёт чаты и сессии агентов**, не отправляет вопросы в модель
(кроме явно разрешённого query rewrite) и не показывает сырые вопросы/ответы.

Host держит не более одного тёплого Java-процесса; ключ — отсортированный
набор открытых индексов. При смене набора индексов процесс перезапускается,
при завершении DSH — убивается (SIGTERM, затем SIGKILL через 3 с). Токен
генерируется на процесс (24 random bytes hex) и в Git/логи не пишется.

### 3.2 Константы

| Константа | Значение |
|---|---|
| имена вариантов | `vector`, `vector-filter-rerank`, `hybrid-bm25`, `vector-rewrite` |
| канонический порядок вариантов | ровно как в строке выше |
| индексы | `s1`, `s2`; «both» = `["s1","s2"]` |
| вопросов в матрице | 10 (`q01`…`q10` из `runner/questions.json`) |
| `candidatePool` | 50 по умолчанию, 1..200 |
| `preTopK` | 10 по умолчанию, 1..20 |
| `postTopK` | 5 по умолчанию, 1..20 |
| инвариант top-K | `postTopK <= preTopK <= candidatePool` |
| `similarityThreshold` | 0.35 по умолчанию, число в `[0,1]`; `null` = фильтр выключен |
| `rrfK` | 60, фиксирован, в UI/API не настраивается |
| `hit/coverage` k | `1`, `3`, `5`, `postTopK` (дубликаты схлопываются) |
| DSH API root | `/rerank-lab/api` |
| DSH Web порт | 3084 (`PORT`), основной DSH `:3080` не трогать |
| Java service token header | `X-Rerank-Token` |
| ready-строка Java | `RERANK_SERVICE_READY {json}` |
| request body limit | Host API 64 KiB, Java batch 1 MiB |
| таймауты | старт Java 120 с, batch 180 с, rewrite 30 с |
| чанк вопросов для live-progress | до 5 вопросов на один `POST /batch` |
| poll run state панелью | 1000 мс |
| хранение конфига | `$DSH_HOME/rerank-lab/config.json` |
| хранение summary run | `$DSH_HOME/rerank-lab/runs/<runId>.json` |
| rewrite-gate | env `RERANK_ALLOW_LIVE_LLM=1` обязателен, иначе `403` |

### 3.3 Переменные окружения

- `DSH_HOME` — по умолчанию `<project>/.dsh-home` (bootstrap/dev);
- `PORT` — Web GUI, по умолчанию `3084`;
- `RERANK_QUESTIONS_FILE` — по умолчанию `<project>/runner/questions.json`;
- `RERANK_RUNNER_HOME` — по умолчанию `<project>/runner`;
- `RERANK_INDEX_DIR_S1`, `RERANK_INDEX_DIR_S2` — пути к готовым индексам;
  если не заданы — `<project>/data/index-s1`, `<project>/data/index-s2`
  (каталог `data/` git-ignored, наполняется вне Git);
- `EMBEDDING_MODEL_PATH` — каталог bge-m3 (обязателен для vector/hybrid);
- `RERANK_ALLOW_LIVE_LLM` — `1` разрешает live query rewrite; по умолчанию
  выключено;
- `RERANK_REWRITE_PROVIDER` / `RERANK_REWRITE_MODEL` — по умолчанию
  `deepseek-official` / `deepseek-flash`.

Индексы и модель в Git не добавляются. Для live-smoke допустимо указывать
`RERANK_INDEX_DIR_S1=../day21_document_indexing/data/index-s1` и
`.../index-s2` (read-only ссылка на существующие артефакты) либо копировать
индексы в `data/` локально — оба варианта не коммитятся.

Относительные пути в `RERANK_INDEX_DIR_*` Host резолвит от корня проекта и
передаёт в Java уже абсолютными (рабочий каталог `mvn exec:java` — `runner/`).
При прямом запуске Java CLI указывать абсолютные пути.

## 4. Экспериментальная матрица

### 4.1 Вопросы

Единственный источник вопросов и gold — `runner/questions.json` (копия
калиброванного набора Day 22, `schema_version: 1`, 10 вопросов, `q01`…`q10`).
Файл не редактируется: вопросы, `required_facts`, `expected_answer`,
`answer_documents`, `gold.s1`/`gold.s2` фиксированы.

Для каждого вопроса в gold есть:

- `chunk_ids` — **все** чанки-свидетельства для данного индекса;
- `required_chunk_ids` — минимальный набор, покрывающий required facts.

Gold задан **отдельно для S1 и S2**, потому что стратегии нарезки разные
(S1 = structured, S2 = fixed). Gold одного индекса нельзя применять к другому.

### 4.2 Оси матрицы

```text
10 вопросов × выбранные варианты (1..4) × выбранные индексы (s1 | s2 | both)
```

Число элементов run: `10 × |variants| × |indexes|` (по умолчанию 10 × 3 × 2 = 60).
Элемент = `(questionId, variant, index)`.

### 4.3 Варианты (точная семантика)

Все варианты используют один и тот же первый этап и одно и то же усечение
`postTopK`, отличаются только этапом между `preTopK` и `postTopK`.

Общий пайплайн:

1. **Первый этап** (глубина `candidatePool`):
   - `vector`, `vector-filter-rerank`, `vector-rewrite` — Lucene kNN по
     эмбеддингу эффективного запроса;
   - `hybrid-bm25` — BM25 по полям Day 21 (`title`, `symbol`, `fqn`, `path`,
     `section`, `text`, `text_ru` с весами Day 22) + kNN, затем RRF
     `1/(rrfK + rank)`; порядок: `rrfScore desc`, затем `bm25Score desc`,
     `vectorScore desc`, `chunkId asc`.
2. **preTopK** — первые `preTopK` кандидатов («top-K до реранка/фильтра»).
3. **Вариантный этап** (см. таблицу).
4. **postTopK** — первые `postTopK` чанков результата («top-K в контексте»).

| Вариант | Эффективный запрос | Этап 3 | Что измеряет |
|---|---|---|---|
| `vector` | исходный | без изменений (только усечение) | baseline vector-only |
| `vector-filter-rerank` | исходный | фильтр по threshold → детерминированный heuristic rerank (раздел 6) | эффект фильтрации+реранка |
| `hybrid-bm25` | исходный | без изменений (RRF уже выполнен на этапе 1) | эффект BM25+RRF |
| `vector-rewrite` | переформулированный (раздел 7) | без изменений (как `vector`) | эффект query rewrite |

Обозначения: **V1** = `vector`, **V2** = `vector-filter-rerank`,
**V3** = `hybrid-bm25`, **V4** = `vector-rewrite`.

Требования к изоляции эффектов: `vector-filter-rerank` не использует BM25 и
не меняет глубину поиска; `hybrid-bm25` не применяет threshold и heuristic
rerank; `vector-rewrite` не применяет фильтр/реранк, чтобы разница с `vector`
была ровно эффектом переформулировки. Комбинации «rewrite + filter»,
«hybrid + threshold» в приёмочную матрицу не входят.

`preTopK` не влияет на варианты без фильтра/реранка (`vector`, `hybrid-bm25`,
`vector-rewrite`): они возвращают первые `postTopK` первого этапа. Для
`vector-filter-rerank` фильтр и реранк видят ровно `preTopK` кандидатов.

### 4.4 Детерминизм и запрет подгонки

- Параметры по умолчанию зафиксированы **априори** (раздел 3.2) и не
  подбираются по gold. Sweep threshold допустим только как отдельное
  sensitivity-исследование в отчёте; headline-матрица всегда на pinned
  значениях.
- Фильтр и реранк не используют `required_chunk_ids`, `chunk_ids`,
  `expected_answer`, `required_facts`, `answer_documents` и любые знания о
  gold. Разрешены только запрос и поля самого чанка (`text`, `title`,
  `section`, `file`, оценки retrieval).
- Одинаковый запрос к одному и тому же индексу с одинаковыми параметрами даёт
  одинаковый порядок. Для `vector-filter-rerank`: `rerankScore desc` →
  `vectorSimilarity desc` → `chunkId asc`. Для остальных вариантов:
  `rrfScore desc` (null для kNN-only), `bm25Score desc` (null для kNN-only),
  `vectorScore desc`, `chunkId asc`; для `vector`/`vector-rewrite` это
  фактически `vectorScore desc` → `chunkId asc`.
- Никаких per-question параметров и ручного выбора чанков.

## 5. Первый этап retrieval (наследуется от Day 22)

- Индекс — готовый Lucene-индекс Day 21: поля `s_chunk_id`, `s_file`,
  `s_title`, `s_section`, `s_start_line`, `s_end_line`, `s_text`,
  `s_synthetic`, вектор `vector`.
- Проверка целостности как в Day 22: `index-meta.json` (`schemaVersion`,
  `dim`, `chunks`, `chunksSha256`, `embedder`, `normalize`), `chunks.jsonl`
  копия, SHA-256, число документов Lucene, совпадение `embedder` и размерности.
- Вектор — bge-m3, L2-нормализация (`index-meta.normalize == "l2"`), поле
  объявлено с `VectorSimilarityFunction.COSINE` (Day 21 indexer). Отсюда
  семантика оценки:
  - `vector_score` — сырой Lucene kNN score, `[0,1]`;
  - `vector_similarity = 2 * vector_score - 1` — косинус, `[-1,1]`,
    округление до 6 знаков.
- `similarityThreshold` сравнивается с `vector_similarity` (не с сырым score),
  на округлённом до 6 знаков значении; чанк проходит при
  `vector_similarity >= similarityThreshold`.
- Сервис сообщает `score_semantics: "lucene-cosine"`; если
  `index-meta.normalize != "l2"` — batch отклоняется (`409`,
  `unsupported_index_similarity`), чтобы не публиковать некорректный threshold.
- BM25: анализаторы Day 22 (`CodeAnalyzer` + `RussianAnalyzer` для `text_ru`),
  веса полей из `Fields.QUERY_BOOSTS`. `allowFixtureIndex` допустим только для
  offline-тестов (`hash-*` индекс).
- Текст чанка нужен только для heuristic rerank внутри Java и **никогда не
  возвращается** в API-ответах (ни `/search`, ни `/batch`, ни Host API).

## 6. Фильтрация и heuristic rerank (`vector-filter-rerank`)

### 6.1 Фильтр

1. Взять `preTopK` кандидатов kNN (все с `vector_similarity`).
2. Отбросить чанки с `vector_similarity < similarityThreshold`.
3. `filtered_out` = число отброшенных; при пустом результате вариант
   возвращает пустой список (без fallback «взять хоть что-то»).

### 6.2 Heuristic rerank (offline, без модели)

Токенизация запроса и полей — тем же Lucene `CodeAnalyzer`, что и BM25
(StandardTokenizer → lowercase → WordDelimiterGraphFilter с
`GENERATE_WORD_PARTS | GENERATE_NUMBER_PARTS | CATENATE_WORDS |
CATENATE_NUMBERS | SPLIT_ON_CASE_CHANGE | SPLIT_ON_NUMERICS |
PRESERVE_ORIGINAL` → FlattenGraphFilter). Без стемминга и без стоп-листа;
токены короче 2 символов отбрасываются, регистр не важен, дубликаты
схлопываются.

Для чанка:

- `q` — множество токенов эффективного запроса;
- `text` — множество токенов `s_text`;
- `titleSection` — множество токенов `s_title + " " + s_section`;
- `termCoverage = |q ∩ text| / |q|`;
- `titleCoverage = |q ∩ titleSection| / |q|`;
- `similarity = max(0, vector_similarity)`;
- `rerankScore = 0.5 * termCoverage + 0.3 * similarity + 0.2 * titleCoverage`
  (округление до 6 знаков).

Сортировка: `rerankScore desc` → `vector_similarity desc` → `chunkId asc`;
затем усечение до `postTopK`. Формула и веса фиксированы контрактом; менять
их можно только новой версией контракта. Rerank не расширяет candidate pool и
не добавляет чанки, отброшенные фильтром.

## 7. Query rewrite (`vector-rewrite`)

### 7.1 Где и как

- Только Host (Node) через `ctx.llm`; Java никогда не вызывает модель и не
  ходит в сеть.
- Модель: `RERANK_REWRITE_MODEL` (по умолчанию `deepseek-flash`),
  `temperature: 0`, `maxTokens: 300`, один вызов на вопрос, без retry.
- Rewrite выполняется только если одновременно:
  1. в конфиге выбран вариант `vector-rewrite`;
  2. `rewriteEnabled=true`;
  3. `RERANK_ALLOW_LIVE_LLM=1`.
  Иначе `POST /run` возвращает `400/403` и панель показывает причину.
- Rewrite — 10 вызовов на run (по одному на вопрос), последовательно; результат
  кэшируется в памяти run и передаётся в Java в `rewritten_queries`.

### 7.2 Инварианты prompt'а и валидация

- System: «переформулируй поисковый запрос для retrieval; верни ТОЛЬКО
  переформулированный запрос одной строкой; сохрани язык, термины,
  идентификаторы, числа, имена файлов/символов; не добавляй факты и не
  отвечай на вопрос; без кавычек, markdown и пояснений; не длиннее 300
  символов».
- User: только текст вопроса из `questions.json`.
- Валидация ответа: trim; снять обрамляющие кавычки/backticks/```; схлопнуть
  пробелы; отклонить пустой результат, результат > 400 символов, многострочный
  после нормализации, а также результат, начинающийся с отказа/пояснения
  («не могу», «вот», «запрос:» и т.п. — список маркеров фиксируется в коде и
  тестах).
- Ошибка/невалидный ответ: элемент получает `error_code = "rewrite_failed"`
  для всех индексов; **никакой тихой подстановки исходного запроса**. Если
  rewrite не был передан для выбранного `vector-rewrite`, Java отдаёт
  `rewrite_missing` (элемент не считается evaluated).
- Сырые переформулировки не персистятся и не попадают в Git/отчёты; в run
  state хранится только `query_hash` (SHA-256, первые 12 hex) и счётчики.

### 7.3 Пределы

Query rewrite — единственная часть Day 23, требующая модель, сеть и
credentials. Он недетерминирован между версиями модели, поэтому:
- offline-тесты используют только stub/готовые `rewritten_queries`;
- live rewrite допустим **только с явным разрешением капитана** (фиксируется в
  `docs/verification.md`); без разрешения вариант помечается непроверенным;
- результаты V4 в отчёте всегда сопровождаются моделью/провайдером и пометкой
  «live / stub».

## 8. Метрики

Считаются по каждому элементу `(questionId, variant, index)` и агрегируются
по `(variant, index)`.

### 8.1 Элемент

Пусть `returned` — финальный список чанков после `postTopK` (в порядке
ранжирования), `required` = `required_chunk_ids` выбранного индекса,
`gold` = `chunk_ids` выбранного индекса.

- `rank(chunk)` — 1-based позиция в `returned`, 0 если чанка нет;
- `requiredRanks` — ранги каждого required-чанка;
- `hit@k` = существует required-чанк с `1 <= rank <= k`;
- `coverage@k` = все required-чанки имеют `1 <= rank <= k`;
- `firstRequiredRank` = минимальный положительный ранг required-чанка, 0 если
  ни одного;
- `mrrContribution` = `1 / firstRequiredRank` или 0;
- `noiseCount` = число чанков в `returned`, которых нет в `gold` (чанк из gold,
  но не required, **не** считается мусором);
- `noiseRatio` = `noiseCount / |returned|` (0 при пустом `returned`);
- `filteredOut` = число отброшенных фильтром (для V2; иначе 0);
- `status`: `ok` или `error` + `error_code` из закрытого списка:
  `rewrite_failed`, `rewrite_missing`, `query_invalid`, `index_error`,
  `service_error`, `internal`.

Ошибки не получают метрик и исключаются из знаменателя агрегата, но
учитываются в `errors`.

### 8.2 Агрегат `(variant, index)`

Поля: `planned`, `evaluated`, `errors`, `strategy` (structured/fixed из
`index-meta`), `hit_at_1/3/5/post_top_k`, `coverage_at_1/3/5/post_top_k`,
`mrr_sum`, `mrr = mrr_sum / evaluated`, `noise_count_total`,
`noise_ratio_mean` (среднее `noiseRatio` по evaluated, 6 знаков),
`returned_mean`, `filtered_out_mean`, `duration_ms_total`.

`mrr_sum` хранится отдельно, чтобы Host мог точно сливать агрегаты из
нескольких чанков batch: суммы складываются, средние пересчитываются
(`mrr_sum`/`evaluated`), никаких «средних средних». При `evaluated = 0`:
`mrr = 0`, `noise_ratio_mean = 0`, `returned_mean = 0`, `filtered_out_mean = 0`
(агрегат существует, но помечен `errors = planned`).

### 8.3 Сравнение S1 vs S2 и победитель

Для каждого варианта сравнить агрегаты S1 и S2 лексикографически:

1. `hit_at_post_top_k` больше — лучше;
2. `coverage_at_post_top_k` больше — лучше;
3. `mrr` больше — лучше (сравнение с допуском `1e-9`);
4. `noise_ratio_mean` меньше — лучше;
5. `errors` меньше — лучше;
6. при полном равенстве — `"s1"` (детерминированный tie-break).

`overall` winner: больше побед по вариантам; при равенстве — суммарные
`hit_at_post_top_k`, затем `coverage_at_post_top_k`, затем `mrr_sum`, затем
меньший `noise_count_total`, затем `"s1"`. Если выбран только один индекс,
`overall` = этот индекс, `wins` отражает только его, а reason фиксирует
`only <index> selected` (сравнения нет). В отчёт выводятся и per-variant
победители, и overall, и reason. «Выигравшая chunking-стратегия» — это
S1 (structured) или S2 (fixed), а не вариант.

## 9. JSON API

Общие правила: только loopback (иначе `403 loopback_only`), JSON с
`content-type: application/json` для POST (иначе `415`), неизвестный route —
`404`, неверный метод — `405` с `allow`. Все успешные ответы содержат `ok:true`
и версию схемы: Host API — `schemaVersion: 1` (camelCase, как в Day 22),
Java-сервис — `schema_version: 1` (snake_case). Ошибки — `ok:false` и `error`.
В ответах **нет** текста чанков, `expected_answer`, `required_facts`,
сырых prompt'ов и переформулированных запросов; вопросы отдаются только
метаданными.

### 9.1 Host API (`/rerank-lab/api`)

#### `GET /status`

```json
{
  "ok": true,
  "app": "dsh-rerank-lab",
  "schemaVersion": 1,
  "startedAt": "2026-12-03T01:30:00.000Z",
  "dshHome": "/…/.dsh-home",
  "workspace": "/…/day23_rag_rerank_dsh",
  "config": { "schemaVersion": 1, "indexes": ["s1", "s2"], "variants": ["vector", "vector-filter-rerank", "hybrid-bm25"], "candidatePool": 50, "preTopK": 10, "postTopK": 5, "similarityThreshold": 0.35, "rewriteEnabled": false },
  "questions": { "count": 10, "ids": ["q01", "q02", "q03", "q04", "q05", "q06", "q07", "q08", "q09", "q10"] },
  "indexes": {
    "s1": { "available": true, "chunks": 98, "strategy": "structured", "embedder": "bge-m3", "dim": 1024 },
    "s2": { "available": true, "chunks": 99, "strategy": "fixed", "embedder": "bge-m3", "dim": 1024 }
  },
  "capabilities": { "retrieval": true, "matrix": true, "rewrite": true, "liveLlmPermitted": false },
  "note": "Retrieval-only Day 23: без чатов и генерации; rewrite требует модель и сеть."
}
```

`available=false` означает «нет каталога/метаданных/модели или normalize != l2»;
run с недоступным индексом отклоняется.

#### `GET /config` / `POST /config`

`GET` → `{ "ok": true, "config": {…} }`.

`POST` — partial patch, валидация по разделу 3.2; ответ `{ok:true, config}`;
ошибки `400 config_invalid` с текстом. Правила:

- `indexes`: непустое подмножество `["s1","s2"]`;
- `variants`: непустое подмножество четырёх id, порядок канонизируется;
- `candidatePool/preTopK/postTopK`: целые, диапазоны, инвариант top-K;
- `similarityThreshold`: число `[0,1]` (или `null`);
- `rewriteEnabled`: boolean; `vector-rewrite` в `variants` требует
  `rewriteEnabled=true`, иначе `400 rewrite_required_for_variant`;
  `rewriteEnabled=true` без `vector-rewrite` — `400 rewrite_without_variant`
  (без тихой автоподстановки);
- `vector-rewrite` + `RERANK_ALLOW_LIVE_LLM!=1` → `403 rewrite_not_permitted`
  (и на `POST /config`, и на `POST /run`).

#### `GET /questions`

```json
{
  "ok": true,
  "count": 10,
  "questions": [
    { "id": "q01", "type": "readme_fact", "difficulty": "easy",
      "gold": { "s1": { "chunks": 1, "required": 1 }, "s2": { "chunks": 2, "required": 1 } } }
  ]
}
```

Без `question`, `expected_answer`, `required_facts`, `answer_documents` и
`locator`. Панель использует только `id` и счётчики.

#### `POST /run`

Тело: `{ "config": {…} }` (опционально; иначе сохранённый конфиг).
Успех `202`:

```json
{ "ok": true, "runId": "3f1c9a2e-4b7d-4c1a-9e2f-1a2b3c4d5e6f", "status": "starting", "totalItems": 60,
  "config": { "schemaVersion": 1, "indexes": ["s1", "s2"], "variants": ["vector", "vector-filter-rerank", "hybrid-bm25"], "candidatePool": 50, "preTopK": 10, "postTopK": 5, "similarityThreshold": 0.35, "rewriteEnabled": false } }
```

Ошибки: `409 run_active` (уже идёт run), `400 config_invalid`,
`400 index_unavailable` (нет выбранного индекса/модели),
`403 rewrite_not_permitted`, `503 questions_unavailable`.

#### `GET /run/{runId}`

Снимок состояния (см. 10.2). `404 run_not_found`, `400 run_id_invalid`.

#### `POST /run/{runId}/cancel`

`200 {ok:true, runId, status:"cancelled"}`; `409 run_terminal` для
завершённого run; `404 run_not_found`.

#### `POST /rewrite` (диагностика)

Тело `{ "questionId": "q01" }`. Требует `RERANK_ALLOW_LIVE_LLM=1` (иначе
`403 rewrite_not_permitted`) и доступных вопросов (иначе `503`). Флаг
`rewriteEnabled` в конфиге на диагностический вызов не влияет. Ответ:

```json
{ "ok": true, "questionId": "q01", "rewrittenQuery": "…", "provider": "deepseek-official", "model": "deepseek-flash", "durationMs": 850 }
```

Эндпоинт не используется панелью и не пишет результат на диск; нужен для
live-smoke и отладки.

### 9.2 Java Retrieval Service (loopback, token)

Запуск: `serve --index s1 --index s2 --port 0 --token <hex> [--embedding-model PATH]`.
`--index` повторяемый; `s1`/`s2` резолвятся через `RERANK_INDEX_DIR_S1/_S2`
или `data/index-s1|2`; путь к каталогу допустим (id = basename, `index-s1` →
`s1`, `index-s2` → `s2`). Для offline-тестов: `--index testdata/synthetic
--embedder hash-256 --allow-fixture-index` (без модели).

Ready-строка в stdout:

```text
RERANK_SERVICE_READY {"port":51234,"indexes":[{"id":"s1","chunks":98,"strategy":"structured","embedder":"bge-m3","dim":1024,"normalize":"l2"}],"score_semantics":"lucene-cosine"}
```

#### `GET /health` (без token)

```json
{ "ok": true, "schema_version": 1, "service": "day23-rerank-retrieval",
  "score_semantics": "lucene-cosine",
  "indexes": [ { "id": "s1", "chunks": 98, "strategy": "structured", "embedder": "bge-m3", "dim": 1024, "normalize": "l2" } ],
  "variants": ["vector", "vector-filter-rerank", "hybrid-bm25", "vector-rewrite"] }
```

#### `POST /search` (token; диагностика, пайплайн `vector`)

```json
{ "query": "…", "index": "s1", "top_k": 5 }
```

Ответ: `{ok, schema_version, generated_at, index:{id,…}, params:{…}, hits:[…], duration_ms}`,
`hits[]` без текста: `rank`, `chunk_id`, `file`, `section`, `lines`,
`vector_score`, `vector_similarity`, `bm25_rank`, `bm25_score`, `rrf_score`,
`rerank_score`, `passes_threshold`. `index` обязателен и должен быть открыт;
`top_k` — целое 1..20 (по умолчанию 5). Ошибки: `400 index_unknown`,
`400 invalid_request`.

#### `POST /batch` (token; матрица)

Запрос:

```json
{
  "schema_version": 1,
  "questions": [
    { "id": "q01", "query": "…",
      "gold": { "s1": { "chunk_ids": ["…"], "required_chunk_ids": ["…"] },
                "s2": { "chunk_ids": ["…"], "required_chunk_ids": ["…"] } } }
  ],
  "indexes": ["s1", "s2"],
  "variants": ["vector", "vector-filter-rerank", "hybrid-bm25"],
  "params": { "candidatePool": 50, "preTopK": 10, "postTopK": 5, "similarityThreshold": 0.35 },
  "rewritten_queries": { "q01": "…" }
}
```

Правила: `questions` 1..10, `id` уникальны, `query` непуст, gold содержит
запрошенные индексы; `indexes` ⊆ открытых индексов; `variants` ⊆ четырёх;
`rewritten_queries` обязателен только для `vector-rewrite` (иначе элемент
`rewrite_missing`); параметры валидируются по разделу 3.2; `rrfK=60` фиксирован.
`similarityThreshold: null` допустим (фильтр выключен), но в `vector-filter-rerank`
тогда `filtered_out=0`.

Ответ:

```json
{
  "ok": true,
  "schema_version": 1,
  "generated_at": "2026-12-03T01:31:00.000Z",
  "params": { "candidatePool": 50, "preTopK": 10, "postTopK": 5, "similarityThreshold": 0.35, "rrfK": 60 },
  "indexes": [ { "id": "s1", "strategy": "structured", "chunks": 98 } ],
  "items": [
    { "question_id": "q01", "index": "s1", "variant": "vector-filter-rerank",
      "status": "ok", "error_code": null, "rewritten": false,
      "query_hash": "9a1f0c3b7d21", "params": { "candidatePool": 50, "preTopK": 10, "postTopK": 5, "similarityThreshold": 0.35 },
      "returned": [ { "rank": 1, "chunk_id": "4fca291c14204662",
                      "vector_similarity": 0.61, "vector_score": 0.805,
                      "bm25_score": null, "rrf_score": null,
                      "rerank_score": 0.72, "passes_threshold": true } ],
      "required_ranks": [1], "first_required_rank": 1,
      "hit_at_1": true, "hit_at_3": true, "hit_at_5": true, "hit_at_post_top_k": true,
      "coverage_at_1": true, "coverage_at_3": true, "coverage_at_5": true, "coverage_at_post_top_k": true,
      "noise_count": 0, "noise_ratio": 0.0, "filtered_out": 2,
      "mrr_contribution": 1.0, "duration_ms": 12 }
  ],
  "aggregates": [
    { "variant": "vector-filter-rerank", "index": "s1", "strategy": "structured",
      "planned": 10, "evaluated": 10, "errors": 0,
      "hit_at_1": 8, "hit_at_3": 9, "hit_at_5": 10, "hit_at_post_top_k": 10,
      "coverage_at_1": 5, "coverage_at_3": 7, "coverage_at_5": 9, "coverage_at_post_top_k": 9,
      "mrr_sum": 7.42, "mrr": 0.742, "noise_count_total": 18, "noise_ratio_mean": 0.36,
      "returned_mean": 5.0, "filtered_out_mean": 2.1, "duration_ms_total": 120 }
  ]
}
```

Порядок `items`: вопросы в порядке запроса → индексы (`s1`, затем `s2`) →
канонический порядок вариантов. Детерминизм: при одинаковом запросе
`items`/`aggregates` идентичны (кроме `generated_at` и `duration_ms`).
Ошибка одного элемента не роняет весь batch (HTTP 200, `status:"error"`).
Коды ошибок HTTP: `401 unauthorized`, `413 body_too_large`,
`400 invalid_request`, `409 unsupported_index_similarity`, `404`/`405` по
маршрутам. Текст чанков не возвращается никогда.

## 10. Run state, прогресс и персистентность

### 10.1 Состояния

```text
starting → running → completed
                   ├→ failed     (сервис не стартовал / 0 evaluated)
                   └→ cancelled  (пользователь или новый run)
```

- `starting`: создан `runId`, посчитан `totalItems`, идёт старт Java-сервиса;
- `running`: batch-чанки выполняются; `completedItems` растёт монотонно;
- `completed`: все запланированные элементы выполнены; ошибки элементов
  допустимы и отражены в `errors`/агрегатах;
- `failed`: ни один элемент не оценён (нет сервиса, нет индекса, все ошибки);
- `cancelled`: отмена; частичные агрегаты сохраняются.

Один активный run на процесс; повторный `POST /run` → `409 run_active`.
Отмена: Host прекращает выдавать следующие batch-чанки; уже отправленный
запрос доигрывается, но его элементы после отмены не добавляются в агрегаты;
run переходит в `cancelled` с частичными агрегатами. `progress.currentVariant/`
`currentIndex` — подсказка для панели, не влияет на данные.

### 10.2 Снимок run

```json
{
  "ok": true,
  "schemaVersion": 1,
  "runId": "3f1c9a2e-4b7d-4c1a-9e2f-1a2b3c4d5e6f",
  "status": "running",
  "startedAt": "2026-12-03T01:30:05.000Z",
  "finishedAt": null,
  "config": { "schemaVersion": 1, "indexes": ["s1", "s2"], "variants": ["vector", "vector-filter-rerank", "hybrid-bm25"], "candidatePool": 50, "preTopK": 10, "postTopK": 5, "similarityThreshold": 0.35, "rewriteEnabled": false },
  "progress": { "totalItems": 60, "completedItems": 24, "currentIndex": "s1", "currentVariant": "hybrid-bm25" },
  "rewrite": { "enabled": false, "provider": null, "model": null, "completed": 0, "failed": 0 },
  "service": { "indexes": ["s1", "s2"], "startedAt": "2026-12-03T01:30:06.000Z" },
  "aggregates": [ { "variant": "vector", "index": "s1", "strategy": "structured", "planned": 10, "evaluated": 4, "errors": 0, "hit_at_post_top_k": 4, "coverage_at_post_top_k": 3, "mrr_sum": 3.25, "mrr": 0.8125, "noise_count_total": 6, "noise_ratio_mean": 0.3 } ],
  "winner": null,
  "errors": [ { "question_id": "q04", "variant": "vector-rewrite", "index": "s2", "code": "rewrite_failed" } ]
}
```

`winner` появляется при `completed`/`cancelled` (если есть evaluated > 0) и
имеет вид:

```json
{
  "by_variant": {
    "vector": { "winner": "s1", "reason": "hit 10 vs 9" },
    "vector-filter-rerank": { "winner": "s2", "reason": "coverage 9 vs 8" },
    "hybrid-bm25": { "winner": "s1", "reason": "tie-break s1" }
  },
  "overall": "s1",
  "wins": { "s1": 2, "s2": 1 },
  "reason": "s1 wins 2 of 3 variant comparisons"
}
```

### 10.3 Персистентность и изоляция сессий

- Конфиг — `$DSH_HOME/rerank-lab/config.json` (атомарная запись как в Day 22).
- Run summary — только при терминальном статусе:
  `$DSH_HOME/rerank-lab/runs/<runId>.json` с полями `schemaVersion, runId,
  startedAt, finishedAt, status, config, progress, aggregates, winner,
  rewrite{counter,model,provider}, errorCodes`; `errorCodes` — массив
  `{question_id, variant, index, code}` (как `errors` в снимке); **без** items,
  запросов, текста и переформулировок.
- В памяти Host — активный run и последние N (≥ 3) снимков; панель получает
  снимок по `runId`.
- Панель хранит связь `sessionId → runId` в `localStorage`
  (`rerank-lab:session-run:v1`); новая сессия не показывает чужой run, даже
  если файл summary существует. `GET /run/{runId}` не привязан к сессии, но
  панель запрашивает только свой `runId`.
- Загрузка старых summary при старте DSH не восстанавливает активный run и не
  блокирует запуск.

## 11. Правая панель «Rerank Lab» (обязательный минимум)

- Заголовок: «Rerank Lab» + бейдж «Day 23 / DSH».
- Статус: доступность S1/S2, состояние сервиса, разрешён ли live rewrite.
- Одна кнопка **«Запустить матрицу»**; во время run — «Остановить».
- Переключатели:
  - варианты: 4 checkbox'а; по умолчанию включены `vector`,
    `vector-filter-rerank`, `hybrid-bm25`; `vector-rewrite` выключен и
    подсвечен как «требует модель и сеть»;
  - индексы: `S1`, `S2`, `both` (по умолчанию `both`);
  - числа: `top-K до реранка` (`preTopK`, 10), `top-K в контексте`
    (`postTopK`, 5), `candidatePool` (50, advanced);
  - `similarityThreshold` (0.35, шаг 0.05, 0..1; неактивен, если V2 выключен).
- Live-статистика во время run: прогресс `completed/total`, текущий
  variant/index, таблица `variant × index` со столбцами `hit@postK`,
  `coverage@postK`, `MRR`, `noise`, `errors`, и блок «ИТОГО» (моноширинный,
  как в Day 22) с победителями per-variant и overall chunking-стратегией.
- Ошибки: баннер с кодом и понятным текстом; кнопка запуска разблокируется
  после терминального статуса.
- Запрещено: показывать текст вопросов, expected answer, текст чанков,
  сырые prompt'ы; создавать чаты/сессии; терять run при перезагрузке страницы,
  если он ещё активен в Host (панель переподключается по своему `runId`).
- Polling 1000 мс, остановка на терминальном статусе.

## 12. Offline-тесты и live-smoke

### 12.1 Offline (обязательно, без сети/модели)

Node (`cd day23_rag_rerank_dsh`):

```bash
npm test        # node --test packages/dsh-rerank-lab/test/*.test.js
npm run check   # node --check всех src/*.js (host, api, state, rewrite, client)
```

Тесты (без сети, LLM — stub):
`state` (валидация/инварианты конфига), `api` (loopback 403, 404/405/415,
status/config/questions/run/cancel), `rewrite` (валидация ответа, отказ,
gating), `aggregation` (merge mrr_sum, средние, winner, tie-break),
`run` (state machine, 409 run_active, cancel, изоляция сессий на уровне
чистых функций).

Java (`cd day23_rag_rerank_dsh/runner`):

```bash
mvn test
```

Тесты на `runner/testdata/synthetic` + `hash-256` (только
`--allow-fixture-index`, без bge-m3 и без сети): четыре варианта, threshold
(включая пустой результат), `preTopK`/`postTopK`, `candidatePool`, детерминизм,
`filtered_out`, `noise`, `mrr`, независимый пересчёт метрик из `returned` и
gold, `vector-rewrite` с переданными `rewritten_queries` и `rewrite_missing`,
batch-агрегаты и merge, серверные endpoint'ы (`/health` 200, `/search` и
`/batch` 401 без token, 405, 400 на неверный variant/index/параметры,
отсутствие `text` в ответах, повторный batch идентичен), проверка
`index-meta.normalize`.

Критерий: реализация не считается готовой, если offline-тесты требуют
`EMBEDDING_MODEL_PATH`, сеть или DeepSeek API.

### 12.2 Live-smoke (только при наличии локальных ассетов)

```bash
cd day23_rag_rerank_dsh
export RERANK_INDEX_DIR_S1="../day21_document_indexing/data/index-s1"
export RERANK_INDEX_DIR_S2="../day21_document_indexing/data/index-s2"
export EMBEDDING_MODEL_PATH="$HOME/project/sufler-rc-robot/models/bge-m3"
./scripts/bootstrap.sh
PORT=3084 ./scripts/dev.sh
```

Проверить: `GET /rerank-lab/api/status` (S1/S2 available), `GET /questions`
(10, без текста), `POST /run` с `[vector, vector-filter-rerank, hybrid-bm25]`
и `indexes=["s1","s2"]`, polling до `completed`, 60 элементов в `items` и 6
агрегатов `variant × index`, отсутствие `text`/`expected_answer` в ответах,
корректный summary-файл без приватных данных, остановка DSH убивает
Java-процесс, `:3080` не затронут.

Query rewrite live — **только после явного разрешения капитана**; тогда
`RERANK_ALLOW_LIVE_LLM=1`, вариант `vector-rewrite`, результат помечается
«live LLM». Без разрешения V4 проверяется только stub'ом offline, а в
`docs/verification.md` явно фиксируется «live rewrite не проверялся».

## 13. Явные пределы

1. Query rewrite требует DSH `ctx.llm` (модель, сеть, credentials) и разрешения
   капитана; он недетерминирован и не входит в offline-CI.
2. Vector/filter/rerank/hybrid/метрики — полностью локальные, без сети и без
   LLM; детерминированы при фиксированных индексе, параметрах и версии кода.
3. Day 23 измеряет только retrieval (попадание required gold chunk, coverage,
   noise, MRR), а не качество ответа; judge и генерации нет.
4. 10 вопросов — маленькая выборка: разница в один вопрос = 10 п.п.;
   статистическую значимость не заявлять.
5. S1/S2 — две стратегии нарезки одного корпуса; сравнение ограничено этими
   двумя индексами Day 21.
6. Индексы, bge-m3, `data/` и `.dsh-home/` не входят в Git; в свежем checkout
   их нужно предоставить через env/локально.
7. Gold-набор фиксирован и не пополняется; менять `questions.json`,
   `required_chunk_ids` или `chunk_ids` под результаты запрещено.
8. Основной DSH на `:3080` не останавливается и не конфигурируется; Day 23
   работает на `:3084` со своим `DSH_HOME`.

## 14. Владение и передача

| Зона | Владелец | Что должно быть готово |
|---|---|---|
| `docs/day23-contract.md` | architect (t1) | этот документ; изменения — через капитана |
| `runner/**` (Java, тесты, synthetic fixture) | retrieval (t2) | варианты V1–V4, параметры, batch/search/health, метрики, offline-тесты |
| `apps/**`, `packages/**`, `scripts/**`, root manifests | frontend (t3) | профиль `rerank-lab`, Host API, панель, run state, Node-тесты |
| `reports/**`, `docs/verification.md` | evaluator (t4) | offline+live проверка, матрица, отчёт, факты/непроверенное |
| read-only review | reviewer (t5) | findings или PASS с остаточными рисками |

Интеграционные точки: JSON схемы раздела 9 (Host ↔ Java), константы 3.2,
метрики/merge/winner раздела 8, run state 10. Если реализация хочет отойти от
контракта — сначала согласование с капитаном и новая версия документа.

## 15. История изменений

| Версия | Дата | Автор | Изменение |
|---|---|---|---|
| 1 | 2026-12-03 | architect | первичная фиксация контракта Day 23 |

## 16. Чек-лист приёмки (для t2/t3/t4/t5)

- [ ] проект не импортирует и не запускает код из `day22_rag_query_dsh`/`day22_rag_query`;
- [ ] `day22_rag_query_dsh` и другие проекты не изменены;
- [ ] конфиг/параметры валидируются по разделу 3.2, инвариант top-K соблюдён;
- [ ] четыре варианта семантически разделены по 4.3, без gold-подгонки;
- [ ] threshold применяется к `vector_similarity = 2*score-1`, а не к сырому score;
- [ ] `vector-filter-rerank` не использует BM25; `hybrid-bm25` не использует threshold/rerank;
- [ ] `vector-rewrite` работает только при `RERANK_ALLOW_LIVE_LLM=1` и валидирует ответ;
- [ ] batch отдаёт `items` и `aggregates`, метрики пересчитываются независимо;
- [ ] в ответах/отчётах нет текста чанков, expected answer, prompt'ов и переформулировок;
- [ ] live-прогресс и таблица сравнения есть в панели; сырые вопросы не показываются;
- [ ] summary run персистится без приватных данных, новая сессия не видит чужой run;
- [ ] offline-тесты (Node + Java) проходят без сети/модели/LLM;
- [ ] live-smoke на `:3084`, `:3080` не затронут, Java-процесс завершается вместе с DSH;
- [ ] Git: `.dsh-home/`, `data/`, модели, credentials, `target/`, Maven-кэш не в индексе;
- [ ] commit/push не выполнялись.

## 17. Дополнение v2: ручной чат с настройками панели

После завершения и review retrieval-матрицы добавлен отдельный сценарий ручных
вопросов. Он не меняет семантику V1–V4, gold, метрики, matrix run или отчёты.

- Профиль содержит preset `rerank-lab-chat` (`Rerank Lab · chat`) с persona,
  time-context и scoped plugin `@ilyalivingstone/dsh-rerank-chat`.
- Плагин регистрирует только `rerank_search`; пользователь задаёт произвольный
  вопрос обычным сообщением DSH, без создания чата на каждый вопрос.
- Конфиг расширен полями `chatVariant` (по умолчанию `vector`), `chatIndex`
  (по умолчанию `s1`) и `chatQueryMode` (`agent` по умолчанию; `original` берёт
  последнее human-сообщение из DSH-сессии, `agent` — необязательный query
  аргумента tool). Они валидируются независимо от выбора матрицы: чат всегда
  выполняет один variant на одном index. Общие `candidatePool`, `preTopK`,
  `postTopK`, `similarityThreshold` применяются из той же сохранённой config.
- В режиме `original` tool регистрирует схему **без аргумента `query`** и
  читает `exec.agent.session` только для поиска последнего `user/message` с
  `source.kind=user`; synthetic/plugin messages пропускаются. Сам вопрос не
  логируется и не персистится tool-ом. Плагин следит за config раз в 250 мс и
  перерегистрирует tool при смене режима, поэтому новый чат/перезапуск не
  требуется.
- На каждый вопрос tool вызывает loopback Host `POST /rerank-lab/api/chat-search`
  только с `{question}`. Host читает актуальную config, проверяет доступность
  индекса, запускает/переиспользует тёплый Java service и вызывает его
  `POST /context` с `X-Rerank-Token`.
- Для V4 Host сначала вызывает существующий RewriteService; live gate и строгая
  валидация обязательны. Java получает `rewritten_query`, отсутствие которого —
  `rewrite_missing` без fallback. Для V1–V3 rewrite не вызывается.
- Java `/context` — единственный endpoint, который возвращает `hit.text`.
  Он требует `include_text=true`, не возвращает query/rewrite и не принимает gold.
  Текст нужен только для ответа в чате; matrix summary, reports и Git его не
  содержат. Панель показывает только chat-контролы и подсказку, не чанки.
- `scripts/dev.sh` экспортирует `PORT` и `RERANK_API_BASE`, чтобы scoped tool
  находил Host и при нестандартном порту.
- С версии 3 Host запускает eager warm-up **сразу** при apply, не дожидаясь
  первого run/chat: открываются все доступные индексы S1/S2. Тёплый сервис с
  надмножеством индексов переиспользуется для run/chat с подмножеством без
  перезапуска JVM. Status публикует `warmup.state` (`starting|ready|failed|
  unavailable`), `indexes`, timestamps и сообщение об ошибке; панель
  опрашивает status, пока идёт прогрев. Ошибка warm-up не блокирует Web UI и
  будет повторена при первом фактическом запросе.

| Версия | Дата | Автор | Изменение |
|---|---|---|---|
| 2 | 2026-12-03 | captain | ручной DSH chat, chatVariant/chatIndex и Java `/context` |
| 3 | 2026-12-03 | captain | chatQueryMode: аргумент модели или исходный human-question; eager warm-up Java-сервиса |
