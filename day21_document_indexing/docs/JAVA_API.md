# Java API и CLI (t1–t4)

Самодостаточный проект дня 21: Java 21/Maven, без donor JAR, без `SUFLER_HOME`,
без абсолютных путей в `pom.xml`. Внешние зависимости — PDFBox, Jackson,
Lucene 10.1.0, ONNX Runtime Java и JUnit 5.

## Сборка и запуск

Из каталога `day21_document_indexing`:

```bash
mvn test
mvn -q exec:java -Dexec.args="ingest --config config/corpus.json --corpus-dir corpus-java --offline"
mvn -q exec:java -Dexec.args="chunk-structured --manifest corpus-java/manifest.json --out data/s1-raw.jsonl"
```

`pom.xml` не содержит абсолютных путей. В `.mvn/maven.config` задан
относительный project-local Maven repository (`.m2-local/`, git-ignored):
общий `~/.m2` в этой среде read-only, а собственный каталог позволяет
собирать проект без записи в HOME. Запускать Maven нужно из корня проекта.

## Пакеты

```
com.ilyalivingstone.aiadvent.day21
├── Day21Cli                     # единая точка входа, reflection-роутинг команд
├── cli/
│   ├── Day21Command             # интерфейс: int run(String[] args)
│   ├── Args                     # --name value / --name=value / флаги
│   └── CliException             # код возврата 2/3/4
├── model/
│   ├── RawChunk                 # вывод chunker'ов: строки, symbol, title, text
│   ├── Chunk                    # финальный JSONL-чанк S1/S2 + метаданные
│   └── CorpusManifest           # модель manifest.json (snake_case)
├── io/
│   ├── Ids                      # детерминированный 16-hex chunk id
│   ├── Json / JsonlWriter       # ручная запись чанка одной строкой
│   ├── JsonlReader              # чтение JSONL в Jackson JsonNode
│   ├── TextLines                # line ranges и code-point offsets
│   ├── Sha256                   # SHA-256 bytes/file
│   └── PathSafety               # относительные POSIX-пути, safe resolve
├── scan/
│   ├── FileFilters              # правила исключений (перенесены из донора)
│   └── CourseCorpusScanner       # generic tree/manifest scanner
├── chunk/
│   ├── MarkdownChunker          # H1–H3, code fences, split by paragraphs
│   ├── JavaAstChunker           # JDK compiler AST: type summary + methods
│   ├── ProcessChunker           # BPMN process summary
│   ├── DiagramChunker           # PlantUML/Mermaid
│   ├── StructureAwareChunker    # RawChunk -> Chunk + metadata/offsets
│   └── ChunkCommand             # CLI chunk-structured
└── corpus/
    ├── CorpusConfig/Loader      # config/corpus.json (та же схема, что у Python)
    ├── TextNormalizer           # verbatim/prose/NFC/LF/page markers
    ├── SecretScanner            # private-key/AWS/credentials/literal-secret
    ├── GlobPattern              # **/*.pem и т.п.
    ├── PdfTextExtractor         # PDFBox 3.0.5
    ├── GitProbe                 # read-only commit/dirty, без git init
    ├── ManifestWriter           # детерминированный snake_case manifest.json
    ├── CorpusIngestor           # ingest orchestration
    └── IngestCommand            # CLI ingest
```

## `Chunk` — общий контракт S1/S2

Поля рекорда:

`id, path, type, symbolKind, symbol, fqn, title, note, startLine, endLine, text,
source, section, strategy, synthetic, syntheticReason, startChar, endChar`

Правила:

- `id` — 16 lowercase hex, `Ids.chunkId(unit, path, symbolKind, symbol, startLine, endLine, text)`.
- `path` — относительный POSIX-путь **внутри единицы корпуса**, без префикса
  `rc-robot/course-corpus/`.
- `type` — `code|doc`; `source` — `readme|article|pdf|code`; `strategy` — `structured|fixed`.
- `startChar/endChar` — code-point offsets и только для доказанного точного среза;
  у synthetic-сводок их нет. `startLine/endLine` — 1-based inclusive.
- `chars()` — UTF-16 code units; `lines()` — `"start-end"`; `file()` = `path`;
  `chunkId()` = `id`. Сериализатор пишет эти производные поля.
- `synthetic=true` требует `syntheticReason` и запрещает offsets.
- `JsonlWriter.toJson(Chunk)` пишет одну строку UTF-8 с детерминированным
  порядком полей; null-поля пишутся как `null`, offsets/reason опускаются.

`RawChunk` — промежуточный формат chunker'ов; менять его поля не нужно.

## Scanner

`CourseCorpusScanner`:

- `scanTree(Path unitRoot)` — обычное дерево; `FileFilters` + разумные defaults
  (`target/**`, `src/test/**`, `src/it/**`, `src/main/resources/**`, `files/**`,
  `**/node_modules/**`, `.env*`, `**/*.pem`, `**/*.key`, `**/*.p12`).
- `scanManifest(Path manifestJson)` — ровно документы манифеста, пути
  unit-relative, без git init и без repo-полей.
- `scan(Path)` — если каталог содержит `manifest.json`, использует манифест.
- `Result` содержит `root`, `unit`, отсортированные `ScannedFile` и warnings.

Никаких `repo`, `branch`, `commitSha`, `dirty` в `Chunk`/`ScannedFile` нет.
Commit SHA пишется только в `manifest.sources`, и только если источник реально
является git-репозиторием (`GitProbe`, read-only).

## Ingest CLI

```bash
mvn -q exec:java -Dexec.args="ingest \
  --config config/corpus.json \
  --transport-root /path/to/rc-robot-transport-srv \
  --corpus-dir corpus-java \
  --offline --clean"
```

Опции: `--config`, `--transport-root`, `--rc-robot-root`, `--corpus-dir`,
`--offline`, `--clean`, `--no-require-min`, `--help`.

Env fallbacks: `RC_ROBOT_TRANSPORT_ROOT`, `RC_ROBOT_ROOT`; `rc_robot_docs` может
наследоваться от `transport_parent`. Exit codes: `0` ok, `2` config/root,
`3` page-equivalent ниже `target_min`, `4` ошибка ingest/валидации.

Инварианты:

- источники открываются read-only; raw-копии пишутся в `raw/<repo>/<path>.raw`;
- `--clean` удаляет только содержимое corpus-dir, сохраняя `raw/` кэш; при
  `--offline --clean` отсутствие raw PDF — ошибка до удаления;
- manifest детерминирован: без timestamp, без абсолютных путей, документы
  отсортированы, SHA-256 raw и extracted, `chars` (code points) и
  `pages_equivalent = chars / chars_per_page`;
- PDF: PDFBox 3.0.5 pinned, страницы → маркеры `<!-- page: N -->`;
- `.git` не создаётся; `config/corpus.json` содержит `corpus.git_marker=false`
  как декларативную настройку, а `CorpusIngestor` всегда пишет в манифест
  `git_marker = "disabled"` или `"existing"`, если каталог уже был
  git-репозиторием.

## Контракт для t2/t3 (index/analysis)

`Day21Cli` находит класс команды по имени, поэтому **не редактируйте**
`Day21Cli` и не добавляйте регистрацию:

| Команда CLI | Класс, который нужно создать |
|---|---|
| `chunk-fixed` | `analysis.FixedChunkCommand` |
| `add-meta` | `analysis.AddMetaCommand` |
| `validate` | `analysis.ValidateCommand` |
| `compare` | `analysis.CompareCommand` |
| `index` | `index.IndexCommand` |
| `export-vectors` | `index.ExportVectorsCommand` |
| `verify-index` | `index.VerifyIndexCommand` |

Требования: публичный класс, публичный конструктор без аргументов, реализует
`com.ilyalivingstone.aiadvent.day21.cli.Day21Command`, возвращает `int`.
Для аргументов используйте `cli.Args`; ошибки бросайте как `CliException`.
Пока класс не создан, CLI печатает `[...] is assigned to a later task` и
возвращает `2`.

Общие помощники, которые не нужно дублировать:

- чтение/запись JSONL — `io.JsonlReader`, `io.JsonlWriter`, `model.Chunk`;
- id — `io.Ids`; offsets/lines — `io.TextLines`; SHA-256 — `io.Sha256`;
- пути — `io.PathSafety`; JSONL-поля не переименовывать;
- манифест — `corpus.ManifestWriter.read/toJson` (snake_case, Jackson).

Рекомендуемое разделение, чтобы не конфликтовать:

- t2 работает в `com.ilyalivingstone.aiadvent.day21.index/**`, читает
  `data/s1-chunks.jsonl`/`s2-chunks.jsonl` и `model.Chunk`;
- t3 работает в `com.ilyalivingstone.aiadvent.day21.analysis/**`, использует
  `chunk.MarkdownChunker`/`JavaAstChunker`/`ProcessChunker`/`DiagramChunker`,
  `model.Chunk`, `ManifestWriter`, `TextLines`, `Ids`;
- t1-файлы (`model/**`, `io/**`, `chunk/**`, `scan/**`, `corpus/**`, `cli/**`,
  `Day21Cli`) не переписывать без согласования; при необходимости расширения
  добавляйте новые классы в свои пакеты.

## Фактические результаты t1 (2026-11-30)

- `mvn test`: 54 теста, 0 failures/errors (см. `mvn -q test`).
- Реальный Java ingest в `corpus-java/` (git-ignored): 10 документов, 9 страниц
  PDF, **73 938 символов**, **41.08 стр. экв.**, source types
  `readme/article/pdf/code`, transport commit
  `53c49eab854e5e194c940ad6d5d8499818f82de4`, docs — не git.
- PDFBox 3.0.5: raw SHA-256 совпадает с Python-корпусом
  (`e0d36581…`), extracted SHA-256 отличается (`b414ef25…` против
  `e20c2756…`), но extracted chars те же — 16 535. Это честно зафиксировано.
- `chunk-structured` на Java-корпусе: **98 чанков**, 7 synthetic (4 class,
  1 interface, 2 process), 91 exact slice — совпадает с прежним S1 по составу
  файлов и числу чанков; id пересчитаны под generic unit.
- На момент t1 Python-путь (`tools/**`, `corpus/**`, `data/**`) ещё не удалялся;
  задача t4 удалила его после успешного полного Java-прогона (см. раздел t4).

## Analysis: fixed chunking, metadata, validation, comparison (t3)

Пакет `com.ilyalivingstone.aiadvent.day21.analysis/**`; t1/t2-классы не
переписывались. Команды CLI уже зарегистрированы в `Day21Cli`.

```bash
# S2 fixed-size (1000 code points, 200 overlap, newline alignment)
# --manifest можно опустить: config/fixed.json теперь указывает на corpus-java/manifest.json
mvn -q exec:java -Dexec.args="chunk-fixed --config config/fixed.json \
  --manifest corpus-java/manifest.json --out target/integration/s2-raw.jsonl"

# Метаданные source/title/file/section/chunk_id/strategy/synthetic + offsets
mvn -q exec:java -Dexec.args="add-meta --strategy s2 \
  --in target/integration/s2-raw.jsonl --out target/integration/s2-chunks.jsonl \
  --manifest corpus-java/manifest.json"

# Проверка same-files/unique ids/exact slices/secrets
mvn -q exec:java -Dexec.args="validate target/integration/s2-chunks.jsonl \
  --manifest corpus-java/manifest.json --config config/corpus.json \
  --same-files data/java-s1-raw.jsonl"

# Детерминированный отчёт
mvn -q exec:java -Dexec.args="compare --s1 data/java-s1-raw.jsonl \
  --s2 target/integration/s2-chunks.jsonl --corpus corpus-java \
  --out target/integration/comparison --no-examples"
```

Классы:

```
analysis/
├── FixedChunker / FixedChunkCommand      # окна, code-point offsets, deterministic id
├── MetadataEnricher / AddMetaCommand     # S1 line range или S2 offsets -> точный срез
├── CorpusValidator / ValidateCommand     # контракт JSONL, coverage, secrets
├── CompareEngine / CompareCommand        # метрики S1 vs S2
├── TextStructures                        # предложения/Java-методы/таблицы/списки
├── ChunkRecord / ChunkLoader / ChunkAligner
├── CorpusModel                           # manifest + нормализованные документы
├── CodePoints / Metrics / AnalysisIo      # Unicode, P95/гистограмма, JSON I/O
└── ReportRenderer                        # report.md/json, audit CSV, examples
```

Контракт S2:

- окно и `startChar`/`endChar` — Unicode code points; `chars` — UTF-16 code units;
  срез точен, завершающий `\n` не входит в чанк;
- id: `sha1("fixed\0path\0start\0end\0sha1(text)")[:16]`;
- `strategy=fixed`, `symbolKind=fixed-window`, `section=title`, `synthetic=false`;
- output — generic `model.Chunk` JSONL (без A3Lab `repo`/`branch`/commit-полей);
  `validate`/`compare` принимают и generic, и старый A3Lab JSONL.

Coverage/report:

- `source_chars` — длина нормализованного файла на диске; `manifest_chars` —
  `totals.chars` ingest без PDF page markers; `page_marker_chars` — сумма строк
  `<!-- page: N -->` с LF; `uncovered_trailing_newline_chars` отделён от
  структурных пропусков;
- `coverage_display` печатает `[99.9%, 100%)` с двумя знаками, поэтому
  99.99% не превращается в ложные 100.0%;
- `report.json`/`report.md`/`violations_audit.csv` не содержат текста
  исходников; excerpts пишутся только в git-ignored `examples/`;
- `audit_decisions.json` рядом с CSV переживает очистку generated-файлов:
  решения восстанавливаются по `violation_id` только при совпадении
  `chunk_id`/`kind`/`boundary_offset`/`boundary_role`; ручные колонки CSV
  имеют приоритет;
- optional cosine читается только из `vectors.jsonl` (t2 `export-vectors`);
  при наличии только `vectors.bin` сравнение честно предупреждает и не
  считает семантику.

## Фактические результаты t3 (2026-11-30)

- `mvn -q -o test`: **143 теста, 0 failures/errors**; из них 47 новых JUnit
  analysis-тестов: Unicode/emoji, overlap/alignment, P95 nearest-rank,
  все четыре вида разрывов, text/effective context-loss, coverage rounding и
  две базы, determinism, приватность excerpts, сохранение ручных вердиктов.
- Реальный Java-прогон на `corpus-java/` (git-ignored): `chunk-fixed` дал
  **99 чанков**, 10/10 файлов, 91 881 UTF-16 chars, окно ≤999; `add-meta`
  подтвердил 99 exact slices; `validate` S2 и S1 (`data/java-s1-raw.jsonl`)
  прошёл с 0 ошибок и `--same-files`.
- Java `compare` на Java-корпусе: S2 coverage **74 081 / 74 091 = 99.99%**
  (`uncovered` — 10 завершающих `\n`, прочих пропусков 0), S1 coverage 76.5%;
  P95 code points S2 = 995, S1 = 2663; разрывы S2:
  55/80 sentence, 60/82 Java-method, 4/26 table, 13/80 list; S1 — 0.
  Отчёт записан в `target/integration/comparison/` (target git-ignored).
- Fixed-семантика воспроизводит Python S2 по составу файлов и большинству
  source-чанков; отличия Java-корпуса — README, сгенерированный Java-ingest, и
  PDFBox extracted text (см. t1), поэтому общие `source_chars` 74 091 против
  74 630 у Python.

## Задача t2: embeddings и Java-индексация (2026-11-30)

### Пакеты

```
com.ilyalivingstone.aiadvent.day21
├── embed/
│   ├── Embedder                 # контракт: name/dim/maxTokens/batchSize/embed/embedAll
│   ├── OnnxBgeM3Embedder        # bge-m3 int8 ONNX, CLS-pooling, L2, батчи по длине
│   ├── UnigramTokenizer         # SentencePiece Unigram из tokenizer.json (XLM-R)
│   ├── EmbeddingCache           # бинарный кэш SUF1, детерминированная запись
│   ├── EmbeddingCacheReader     # строгий разбор кэша для diagnostics/verify
│   ├── HashingEmbedder          # детерминированная заглушка для JUnit
│   └── Vectors                  # L2-норма, cosine, finite
└── index/
    ├── Fields                   # имена BM25/stored/vector-полей
    ├── Analyzers                # code analyzer + RussianAnalyzer для text_ru
    ├── ChunkJsonlReader         # JSONL -> model.Chunk, проверка производных полей
    ├── EmbeddingContext         # текст вектора и версия ключа кэша
    ├── LuceneIndexBuilder       # сборка Lucene + кэша + index-meta.json
    ├── IndexMeta/IndexFiles     # метаданные и имена файлов каталога индекса
    ├── IndexSnapshot            # независимое открытие Lucene/chunks/cache
    ├── LuceneVectors            # чтение HNSW-векторов через FloatVectorValues
    ├── VectorExporter           # vectors.jsonl + vectors-diagnostics.json
    ├── IndexVerifier            # независимая проверка documents/vectors/metadata
    └── Index/ExportVectors/VerifyIndexCommand
```

Перенесены из donor-проекта `sufler-rc-robot` только необходимые части
(`search/.../embed/**` и `search/.../index/{Fields,Analyzers,SearchIndexBuilder}`).
`search`, `ask`, `server`, `rerank`, `DuplicateCatalog` и `ChunkWindows` не
копировались. Donor JAR, `indexer.jar`, `sufler.jar` и `SUFLER_HOME` не
используются; `pom.xml` ссылается напрямую на Maven-артефакты Lucene 10.1.0 и
ONNX Runtime 1.20.0.

### CLI

```bash
# одна модель на оба индекса, путь только через окружение или --model
export EMBEDDING_MODEL_PATH=/path/to/bge-m3     # каталог с tokenizer.json/config.json/*.onnx

mvn -q exec:java -Dexec.args="index \
  --chunks data/java-s1-raw.jsonl --index data/index-java-s1"

mvn -q exec:java -Dexec.args="export-vectors \
  --index data/index-java-s1 --chunks data/java-s1-raw.jsonl --strict"

mvn -q exec:java -Dexec.args="verify-index \
  --index data/index-java-s1 --require-export \
  --report data/index-java-s1/verify-report.json"
```

`index`: `--chunks`, `--index`, `--cache` (по умолчанию `<index>/vectors.bin`),
`--model` (по умолчанию `EMBEDDING_MODEL_PATH`), `--max-tokens` (512),
`--batch` (8), `--threads` (0 = auto), `--no-embeddings`. Exit codes:
`0` ok, `2` аргументы/конфиг модели, `4` ошибка данных/сборки.

`export-vectors`: `--index`, `--chunks`, `--out`, `--diagnostics`,
`--sort chunks|id`, `--include-unmatched`, `--strict`. Exit codes: `0` ok,
`2` аргументы, `3` strict mismatch, `4` данные.

`verify-index`: `--index`, `--chunks`, `--report`, `--require-export`. Exit
codes: `0` ok, `2` аргументы, `3` проверка не прошла, `4` индекс не читается.

В коде нет абсолютных путей и `SUFLER_HOME`; модель (≈2,7 ГБ) не коммитится,
в Git попадают только исходники/тесты.

### Профиль эмбеддинга

- модель `bge-m3` (ONNX-экспорт Xenova/bge-m3), pooling `cls`, normalize `l2`;
- `dim=1024`, `maxTokens=512`, `batch=8` — значения по умолчанию и фиксируются
  в `index-meta.json` обеих сборок;
- текст вектора: `path + symbol + fqn + title + section + text` (без `repo`,
  которого нет в generic-модели), `embeddingContext="path+symbol+fqn+title+section-v1"`;
- ключ кэша `d21-context-v1:<chunk_id>`; старые donor-ключи `context-v1:` не
  переиспользуются, поэтому смена схемы контекста не даёт молчаливых векторов;
- `vectors.bin` сортируется по ключу, поэтому одинаковый набор векторов даёт
  побайтово одинаковый файл.

### Каталог индекса

| Файл | Назначение |
|---|---|
| `index-meta.json` | `chunks/indexedDocuments/embedded/fromCache`, `dim`, `embedder`, `embeddingContext`, `maxTokens`, `batchSize`, `pooling`, `normalize`, `strategy`, `sources`, SHA-256 чанков/кэша, `cacheKeyPrefix`, `luceneVersion`; пути внутри каталога относительные |
| `chunks.jsonl` | копия входного JSONL, по ней verify сверяет id |
| `vectors.bin` | кэш `SUF1` (big-endian magic/version/dim/count, записи `uint8 len + id + float32×dim`) |
| `vectors.jsonl` | `{"chunk_id":"…","dim":1024,"vector":[…]}` в порядке chunks (или id), детерминирован |
| `vectors-diagnostics.json` | факты по кэшу/чанкам/Lucene/экспорту, `key_mapping`, `strict_issues`, `warnings` |
| `verify-report.json` | опциональный JSON-отчёт `verify-index --report` |
| Lucene-файлы | BM25 + HNSW-вектор `vector` |

Обязательные метаданные пишутся **stored-полями** Lucene:
`s_chunk_id, s_source, s_title, s_file, s_section, s_strategy, s_synthetic,
s_start_char/s_end_char (только для synthetic=false), s_synthetic_reason,
s_exact_slice, s_start_line/s_end_line, s_type, s_symbol_kind, s_symbol,
s_fqn, s_note, s_text, s_chars`. Индексируемые текстовые поля: `title`,
`symbol`, `fqn`, `path`, `section`, `text`, `text_ru`.

### Что проверяет verify-index

- `index-meta.json`: схема, `chunks = indexedDocuments = embedded+fromCache`,
  `dim/embedder/embeddingContext/maxTokens=512/batchSize=8/pooling/normalize`,
  стратегия, SHA-256 копии чанков и кэша;
- копию `chunks.jsonl`: уникальные id, обязательные source/title/section/
  strategy, `synthetic XOR offsets`;
- каждый Lucene-документ через stored-поля: id 16-hex, source, title, file
  (relative POSIX), section, strategy, offsets, synthetic/reason, type, lines,
  text и `chars = text.length`; id документов совпадают с id чанков;
- векторы Lucene: `dim`, конечность, L2-норму; кэш: `dim`, count, уникальные
  ключи, отсутствие хвоста, точное совпадение векторов с Lucene;
- `vectors.jsonl` (если есть или `--require-export`): число строк, id, dim и
  точное совпадение значений с Lucene;
- контрольные запросы: `matchAll`, BM25 `TermQuery` по title и kNN по вектору
  первого документа (`topScore=1.0`), `checkIntegrity` листьев.

Проверка открывает Lucene заново и не использует `sufler info`.

### Фактические результаты t2

> Промежуточный прогон t2 на существовавших тогда Python-era чанках. Финальные
> артефакты t4 — `data/index-s1`/`data/index-s2`, собранные из Java-чанков;
> их числа и SHA-256 — в разделе «Задача t4» ниже.

- `mvn -q -o test`: **143 теста, 0 failures/errors** без модели (ONNX-класс
  корректно пропускается через assumption). С
  `EMBEDDING_MODEL_PATH=$HOME/project/sufler-rc-robot/models/bge-m3`:
  **149 тестов, 0 failures/errors**, 6 ONNX-тестов реально выполняются.
- `data/index-java-s1` из `data/java-s1-raw.jsonl` (t1): **98 документов**,
  `embedded=98`, `fromCache=0`, `dim=1024`, 76 723 мс; повторная сборка:
  `embedded=0`, `fromCache=98`, 1 016 мс.
- `data/index-java-s2` из `data/s2-chunks.jsonl`: **99 документов**,
  `embedded=99`, `fromCache=0`, `dim=1024`, 86 108 мс; повторная сборка:
  `embedded=0`, `fromCache=99`, 860 мс.
- `export-vectors --strict` для обоих: S1 — 98 строк, SHA-256
  `b001e6c9678824b2fe911f41ebbd327d7371419596ffc1f8d94295ac1d90753a`;
  S2 — 99 строк, SHA-256
  `c6e059e32bc76043a8fccf81a6f93c83ffb4691298c14306e127f43c3908bec0`.
  Повторный экспорт и пересборка индекса дают те же SHA-256 (детерминизм).
- `verify-index --require-export`: **ok** для обоих (98/99 documents,
  векторы кэша = Lucene, `vectors.jsonl` = Lucene, kNN `topScore=1.0`,
  BM25 hits > 0); отчёты — `data/index-java-*/verify-report.json`.
- Оба `index-meta.json` совпадают по `embedder=bge-m3`, `dim=1024`,
  `maxTokens=512`, `batchSize=8`, `embeddingContext`; отличаются только
  `strategy` (`structured`/`fixed`) и состав чанков.
- S2 сейчас построен из существующего `data/s2-chunks.jsonl` (Python-era
  fixed chunks с полными метаданными). Java-S2 из t3 индексируется той же
  командой: `index --chunks data/<java-s2>.jsonl --index data/index-java-s2`.
- `CommandSkeletonTest` обновлён: `index/export-vectors/verify-index --help`
  теперь возвращают `0` (команды реализованы), а не `2`.

## Ограничения

- Индексы, embeddings, export/verify-vectors — задача t2; fixed-size,
  add-meta, validate/compare и отчёты реализованы в `analysis/**` (t3).
- `corpus-java/`, `data/**`, `.m2-local/`, `target/` — локальные/git-ignored.
- PDFBox extracted text не побайтово равен pypdf; сравнивать нужно по смыслу
  (chars/pages), а extracted hash фиксировать от Java-прогона.
- Java AST использует JDK compiler API; для синтаксически битого файла
  выдаётся fallback-чанк `file` с `parse_error`, как в доноре.

## Задача t4: единый Maven Exec pipeline (2026-11-30)

`run.sh` — единственная точка входа. Он вызывает только Maven:
`mvn test` и `mvn exec:java -Dexec.args="<command> ..."`. В нём нет
`java -jar`, `indexer.jar`, `sufler.jar`, `SUFLER_HOME` и путей к donor
`target/`. Обязательные переменные окружения: `RC_ROBOT_TRANSPORT_ROOT`
(кроме `--skip-ingest`) и `EMBEDDING_MODEL_PATH`; последняя передаётся
Maven-процессу как есть, в исходниках и `pom.xml` пути к модели нет.

Порядок шагов зафиксирован в скрипте:

```bash
mvn test
mvn -q exec:java -Dexec.args="ingest --config config/corpus.json \
  --corpus-dir corpus-java --transport-root \"$RC_ROBOT_TRANSPORT_ROOT\" --offline --clean"
mvn -q exec:java -Dexec.args="chunk-structured \
  --manifest corpus-java/manifest.json --out data/s1-raw.jsonl"
mvn -q exec:java -Dexec.args="add-meta --strategy s1 --in data/s1-raw.jsonl \
  --out data/s1-chunks.jsonl --manifest corpus-java/manifest.json"
mvn -q exec:java -Dexec.args="chunk-fixed --config config/fixed.json \
  --manifest corpus-java/manifest.json --out data/s2-raw.jsonl"
mvn -q exec:java -Dexec.args="add-meta --strategy s2 --in data/s2-raw.jsonl \
  --out data/s2-chunks.jsonl --manifest corpus-java/manifest.json"
mvn -q exec:java -Dexec.args="validate data/s1-chunks.jsonl \
  --manifest corpus-java/manifest.json --config config/corpus.json \
  --same-files data/s2-chunks.jsonl"
mvn -q exec:java -Dexec.args="validate data/s2-chunks.jsonl \
  --manifest corpus-java/manifest.json --config config/corpus.json \
  --same-files data/s1-chunks.jsonl"
mvn -q exec:java -Dexec.args="index --chunks data/s1-chunks.jsonl \
  --index data/index-s1 --max-tokens 512 --batch 8"
mvn -q exec:java -Dexec.args="index --chunks data/s2-chunks.jsonl \
  --index data/index-s2 --max-tokens 512 --batch 8"
mvn -q exec:java -Dexec.args="export-vectors --index data/index-s1 \
  --chunks data/s1-chunks.jsonl --strict"
mvn -q exec:java -Dexec.args="export-vectors --index data/index-s2 \
  --chunks data/s2-chunks.jsonl --strict"
mvn -q exec:java -Dexec.args="verify-index --index data/index-s1 \
  --chunks data/s1-chunks.jsonl --require-export \
  --report data/index-s1/verify-report.json"
mvn -q exec:java -Dexec.args="verify-index --index data/index-s2 \
  --chunks data/s2-chunks.jsonl --require-export \
  --report data/index-s2/verify-report.json"
mvn -q exec:java -Dexec.args="compare --s1 data/s1-chunks.jsonl \
  --s2 data/s2-chunks.jsonl --corpus corpus-java \
  --index-s1 data/index-s1 --index-s2 data/index-s2 --out comparison --strict"
```

Флаги: `--clean`, `--skip-ingest`, `--allow-download`, `--skip-tests`.
`--clean` удаляет только `data/`, `logs/`, `target/smoke` и generated-отчёты
`comparison/`, сохраняя `manual_audit.md`/`audit_decisions.json`. Скрипт
печатает тайминг каждого шага, сводку `index-meta.json` и итоговый
`[run] OK`; полный лог — `logs/run.log`.

### Удаление Python-слоя

После успешного полного Java-прогона удалены `tools/**`, `tests/**`,
`requirements.txt`, `.venv/` и `__pycache__`. `testdata/synthetic/**`
сохранены и используются JUnit-тестами; `config/*.json` остались, потому что
их читают Java ingest/chunk/validate. Старые donor-JAR инструкции заменены на
Maven Exec во всех документах.

### Фактические результаты t4 (холодный и warm прогоны)

- `mvn test`: 143 теста без модели; с `EMBEDDING_MODEL_PATH` — 149 тестов
  (6 ONNX), 0 failures/errors.
- `./run.sh --clean` (30.11.2026): **226 с (3 мин 46 с)**, exit 0;
  `mvn test` 15 с, ingest 4 с, S1 chunk+meta 8 с, S2 8 с, validate 11 с,
  index S1 70 с (`durationMs=61859`), index S2 85 с (`durationMs=76920`),
  export 7 с, verify 7 с, compare 10 с.
- Повторный `./run.sh`: **81 с (1 мин 21 с)**, exit 0; оба индекса
  `embedded=0, fromCache=98/99`, `durationMs=845/783`, экспорт и verify дают
  те же SHA-256.
- Корпус: 10 документов, 73 938 chars, 41.08 стр. экв., 9 страниц PDF,
  manifest SHA-256 `c950b38e…`; S1 — 98 чанков (7 synthetic, 91 exact,
  67 024 UTF-16 chars); S2 — 99 чанков (99 exact, 91 881 UTF-16 chars),
  `--same-files` для обоих прошёл.
- Индексы: 98/99 документов, `dim=1024`, `bge-m3`, `maxTokens=512`,
  `batchSize=8`, `embeddingContext=path+symbol+fqn+title+section-v1`;
  `vectors.bin` 404 560/408 688 байт, SHA-256 `2f2e5ac9…`/`94681727…`;
  `vectors.jsonl --strict` 98/99 строк, SHA-256
  `b001e6c9678824b2fe911f41ebbd327d7371419596ffc1f8d94295ac1d90753a` и
  `721b71378823b75c178e8ad657972b58edb35a054e7cb234c809f9efcebcb667`;
  `verify-index --require-export` — ok, 38 проверок на индекс, L2=1.0,
  kNN `topScore=1.0`, BM25 hits > 0.
- `compare --strict`: S1 coverage 76.5% (56 665/74 091), S2 99.99%
  (74 081/74 091, 10 завершающих `\n`), overlap S2 19.4%, разрывы
  S2 — sentence 55/80, java_method 60/82, table 4/26, list 13/80;
  context-loss text 8.8%/87.1%, effective 0.0%/85.9%, cosine < 0.55 — 0/0,
  средний cosine 0.884/0.925. CSV — 132 строки, 20 вердиктов
  (15 true / 5 false), `audit_decisions.json` перенесён на новые
  `violation_id` и перепроверен по локальным `examples/`.
- В коммитируемых файлах нет абсолютных путей к модели: путь приходит только
  из `EMBEDDING_MODEL_PATH`, корпус/индексы/логи/examples — git-ignored.
  Git-коммиты не создавались.

### Ограничения t4

- Полный pipeline требует локальный приватный транспорт и модель; без них
  воспроизводятся только JUnit-тесты на synthetic fixtures.
- Maven на JDK 25 печатает предупреждения Lucene/ONNX о неподдерживаемой
  версии Java; `maven.compiler.release=21`, сборка и прогоны успешны.
- PDFBox-текст отличается от исторического `pypdf`-прогона, поэтому
  README/строки/offsets Java-корпуса не совпадают с прежними; это
  зафиксировано в NOTICE и отчёте.

## Задача t6: закрытие findings аудита t5 (2026-11-30)

**F1 (medium):** `ReportRenderer` больше не хардкодит legacy `--corpus corpus`.
Секция «10. Воспроизведение» берёт фактический корень корпуса из
`inputs.corpus.root` (для текущего прогона — `corpus-java`) и рендерит
`--strict`. `comparison/report.md` перегенерирован; документированная команда

```bash
mvn -q exec:java -Dexec.args="compare --s1 data/s1-chunks.jsonl \
  --s2 data/s2-chunks.jsonl --corpus corpus-java \
  --index-s1 data/index-s1 --index-s2 data/index-s2 --out comparison/ --strict"
```

выполнена дословно: exit 0, exact-slice ошибок нет, повторный запуск даёт те же
SHA-256 `report.md`/`report.json`/`violations_audit.csv`. `report.json`,
CSV, `manual_audit.md` и `audit_decisions.json` не изменились относительно
прогона t4; `report.md` изменился только в секции воспроизведения. Ручные
вердикты сохранены: 20 из 132 (15 `true_break`, 5 `false_positive`).

**F2 (low):** в `config/fixed.json` manifest по умолчанию теперь
`corpus-java/manifest.json`. `chunk-fixed --config config/fixed.json` без
`--manifest` даёт те же 10 документов, 99 чанков и **91 881 UTF-16 chars**,
что и явный `--manifest corpus-java/manifest.json`; SHA-256 обоих JSONL
совпадает (`f149527365397339…`).

**F3 (low):** в `config/corpus.json` выставлено `corpus.git_marker=false`.
`CorpusIngestor` не создаёт `.git` и пишет в манифест `git_marker=disabled`;
проверено реальным ingest в отдельный `target/t6/corpus` (10 документов,
73 938 chars, 41.08 стр. экв., `.git` отсутствует). README и этот документ
синхронизированы.

Проверки t6: `mvn -q test` — 143 теста, 0 failures; synthetic smoke — 6
документов, S1 23 (21 exact/2 synthetic), S2 11 (11 exact), `validate
--same-files` ok; реальный `compare --strict` с текущими `data/index-s1|s2` —
exit 0. Индексы и векторы не пересобирались: SHA-256 `data/s1-chunks.jsonl`,
`data/s2-chunks.jsonl`, `vectors.jsonl` и `index-meta.json` остались прежними.
