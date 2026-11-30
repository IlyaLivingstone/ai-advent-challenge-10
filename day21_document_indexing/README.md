# День 21. Индексация документов: две стратегии нарезки, два Lucene-индекса

Самодостаточный Java 21/Maven-проект: один приватный корпус
`rc-robot-transport-srv`, две независимые стратегии нарезки, два раздельных
Lucene-индекса на одной модели **bge-m3**, детерминированный JSON-экспорт
векторов, независимая проверка индексов, отчёт сравнения и ручной аудит.
Никаких donor JAR, `indexer.jar`/`sufler.jar` и `SUFLER_HOME` нет: pipeline
запускается только через Maven Exec.

Код и инструкция: этот каталог. Корневая запись курса — в
[README.md](../README.md). Происхождение перенесённых классов — в
[NOTICE.md](NOTICE.md), API/CLI и фактические прогоны — в
[docs/JAVA_API.md](docs/JAVA_API.md). Видеодемонстрация — [demo21.mov](demo21.mov)
(3 мин 04 с); сценарий записи — [VIDEO_SCRIPT.md](VIDEO_SCRIPT.md).

## Что сделано

| Требование | Реализация |
|---|---|
| Корпус из разных источников | Java ingest: 10 документов; 1 README, 2 статьи, 1 PDF (9 страниц), 4 Java, 2 BPMN; **73 938 символов**, **41.08 стр. экв.** при 1800 симв./стр. |
| Извлечение текста и манифест | `corpus/CorpusIngestor`: read-only источники, PDFBox 3.0.5, нормализация, SHA-256 raw/extracted, `corpus-java/manifest.json` |
| S1 structure-aware | `chunk/StructureAwareChunker`: Markdown H1–H3, Java AST (JDK compiler API), BPMN-сводки → `data/s1-chunks.jsonl` |
| S2 fixed-size | `analysis/FixedChunker`: окно 1000 code points, overlap 200, выравнивание по `\n` → `data/s2-chunks.jsonl` |
| Метаданные | `analysis/MetadataEnricher`: `source`, `title`, `file`, `section`, `chunk_id`, `strategy`, offsets, synthetic-пометки |
| Валидация | `analysis/CourseValidator`: обязательные поля, UTF-16 `chars`, уникальные id, сверка `text` с исходником, запрет путей/секретов, `--same-files` |
| Два индекса | `data/index-s1/`, `data/index-s2/`: Lucene 10.1.0 + `index-meta.json` + `vectors.bin` + `vectors.jsonl` |
| JSON-индекс | `index/VectorExporter`: чтение Lucene/кэша SUF1 → `vectors.jsonl` (dim 1024) + `vectors-diagnostics.json`, `--strict` |
| Независимая проверка | `index/IndexVerifier`: заново открывает Lucene, сверяет meta/chunks/stored-поля/векторы/кэш/экспорт + matchAll/BM25/kNN |
| Сравнение | `analysis/CompareEngine`: count/mean/median/min/max/p95, покрытие/overlap, 4 типа разрывов, context-loss, cosine-эвристика |
| Ручная проверка | 20 из 132 границ: 15 истинных разрывов, 5 ложных срабатываний → `comparison/manual_audit.md` |
| Воспроизведение | `run.sh`: `mvn test` → ingest → S1/S2 → validate → 2 индекса → export → verify → compare |
| Тесты | **143** JUnit без модели, **149** с `EMBEDDING_MODEL_PATH` (6 ONNX-тестов), 0 failures/errors |

## Самодостаточность и приватность

- `run.sh` вызывает только `mvn test` и `mvn exec:java`. В нём нет
  `java -jar`, `$SUFLER_HOME`, путей к donor `target/`, `indexer.jar` или
  `sufler.jar`.
- Модель bge-m3 (≈2,7 ГБ) не коммитится. Путь передаётся извне через
  `EMBEDDING_MODEL_PATH` (каталог с `tokenizer.json`/`config.json`/`*.onnx`
  или сам `.onnx`); в исходниках и `pom.xml` абсолютных путей нет.
- Корпус собран из локальных приватных репозиториев. В Git **не попадают**:
  исходники, `corpus-java/raw/**`, извлечённый текст, `data/**`, индексы, кэш
  векторов, логи и реальные примеры с текстом. Всё это в [.gitignore](.gitignore).
- В Git попадают Java-исходники, `pom.xml`, тесты, `config/`, synthetic
  fixtures, docs и агрегированные отчёты без текста приватных источников.
- Внешний `sufler-rc-robot` использовался только read-only; сборка jar'ов
  donor-проекта не выполняется.

### Зависимости

| Компонент | Версия | Назначение |
|---|---|---|
| Java | 21 (`maven.compiler.release=21`) | компиляция и запуск |
| Maven | 3.9.x | сборка, тесты, `exec:java` |
| PDFBox | 3.0.5 | извлечение текста PDF |
| Lucene | 10.1.0 | BM25 + HNSW-векторы |
| ONNX Runtime Java | 1.20.0 | bge-m3 |
| Jackson | 2.18.2 | JSON/JSONL |
| JUnit Jupiter | 5.11.4 | тесты |
| bge-m3 | Xenova/bge-m3, quantized ONNX | одна embedding-модель для обеих стратегий |

Общий `~/.m2` в этой среде read-only, поэтому `.mvn/maven.config` задаёт
относительный project-local репозиторий `.m2-local/` (git-ignored). Maven
нужно запускать из корня `day21_document_indexing`.

## Быстрый старт

```bash
cd day21_document_indexing        # из корня курса

# пути на машине курса; $HOME = /Users/<user>, замените на свои
export RC_ROBOT_TRANSPORT_ROOT="$HOME/project/A3Lab/rc-robot/rc-robot-transport-srv"
export EMBEDDING_MODEL_PATH="$HOME/project/sufler-rc-robot/models/bge-m3"

./run.sh --clean          # холодный прогон: ingest + нарезка + два индекса + отчёт
./run.sh                  # warm-прогон: векторы из кэша
./run.sh --allow-download # только если raw-PDF ещё нет: один раз скачать PDF с Zenodo
./run.sh --skip-ingest    # пересобрать S1/S2/индексы/отчёт без приватного ingest
./run.sh --skip-tests     # пропустить JUnit-этап
```

`run.sh`:

1. `mvn test` (143 теста без модели; с `EMBEDDING_MODEL_PATH` — 149);
2. `ingest` в `corpus-java/` (по умолчанию `--offline`, raw-PDF переиспользуется);
3. `chunk-structured` + `add-meta --strategy s1`;
4. `chunk-fixed` + `add-meta --strategy s2`;
5. `validate` обоих JSONL с взаимным `--same-files`;
6. два раздельных `index` одинаковыми флагами (`--max-tokens 512 --batch 8`);
7. `export-vectors --strict` для обоих индексов;
8. `verify-index --require-export` с JSON-отчётом;
9. `compare --strict` с обоими индексами (cosine читается из `vectors.jsonl`);
10. печатает сводку `index-meta.json` и итоговый `[run] OK`.

Полный лог — `logs/run.log` (git-ignored). `--clean` удаляет только
сгенерированные `data/`, `logs/`, `target/smoke` и файлы отчёта в
`comparison/`; `comparison/manual_audit.md` и `comparison/audit_decisions.json`
сохраняются, а вердикты ручного аудита применяются к новому CSV автоматически.

### Синтетический smoke без модели

```bash
mvn -q exec:java -Dexec.args="ingest \
  --config testdata/synthetic/config/corpus.synthetic.json \
  --transport-root testdata/synthetic/service \
  --rc-robot-root testdata/synthetic/rc_robot \
  --corpus-dir target/smoke/corpus --clean --no-require-min"
mvn -q exec:java -Dexec.args="chunk-structured \
  --manifest target/smoke/corpus/manifest.json --out target/smoke/s1-raw.jsonl"
mvn -q exec:java -Dexec.args="chunk-fixed --config config/fixed.json \
  --manifest target/smoke/corpus/manifest.json --out target/smoke/s2-raw.jsonl"
```

## Параметры

| Параметр | Значение | Где зафиксировано |
|---|---|---|
| page-equivalent | `chars / 1800`, минимум 30, цель 35–45 | `config/corpus.json` |
| Нормализация | NFC, LF, без хвостовых пробелов, ≤1 пустой строки; `verbatim` для `.md/.java/.bpmn`, `prose` для PDF | `config/corpus.json` |
| S1 Markdown | H1–H3, `title` = путь заголовков, мягкий лимит 3000 символов | `chunk/StructureAwareChunker` |
| S1 Java | AST: class/interface summary + методы + окна 160 строк / 8000 символов, overlap 15 строк | `chunk/JavaAstChunker` |
| S1 BPMN | сводка процесса (`process`) | `chunk/ProcessChunker` |
| S2 fixed | окно **1000 code points**, overlap **200**, выравнивание конца по `\n` (правая половина окна); manifest по умолчанию — `corpus-java/manifest.json` | `config/fixed.json` |
| Embedding | bge-m3 quantized ONNX, CLS + L2, **dim 1024**, **maxTokens 512**, **batch 8** | `index/IndexCommand`, `index-meta.json` |
| Векторный контекст | `path+symbol+fqn+title+section-v1` | `index/EmbeddingContext` |
| `chars` в JSONL | UTF-16 code units; размеры в отчёте считаются и в code points, и в UTF-16 | `analysis/**` |

## Фактические результаты (30.11.2026)

### Корпус

| Тип | Документов | Символов | Стр. экв. |
|---|---:|---:|---:|
| readme | 1 | 3 988 | 2.216 |
| article | 2 | 9 488 | 5.271 |
| pdf | 1 | 16 535 | 9.186 |
| code | 6 | 43 927 | 24.405 |
| **Итого** | **10** | **73 938** | **41.08** |

Манифест: SHA-256 `c950b38ececd46b23d440eee301681193a3ab4dca942b174efb702883bbe4e5b`;
транспорт — git commit `53c49eab854e5e194c940ad6d5d8499818f82de4`, `dirty=false`;
docs — не git (`commit_sha: null`); PDF — Zenodo `10.5281/zenodo.18226194`,
CC-BY-4.0, 9 страниц, 16 535 символов, raw SHA-256 `e0d36581…`.
Минимум 30 стр. экв. и диапазон 35–45 соблюдены.

### Нарезка и индексы

| Метрика | S1 structure-aware | S2 fixed-size |
|---|---:|---:|
| Чанков | 98 | 99 |
| Из них synthetic-сводок | 7 | 0 |
| Средний размер, code points | 683.9 | 928.1 |
| Медиана, code points | 430.5 | 960.0 |
| P95 (nearest-rank), code points | 2663 | 995 |
| Минимум / максимум | 19 / 3533 | 236 / 999 |
| Покрытие исходников точными срезами | 76.5% | 99.99% |
| Overlap (перекрытие) | 0.0% | 19.4% |
| Разрывы предложений | 0 / 70 | 55 / 80 (68.8%) |
| Разрывы Java-методов | 0 / 108 | 60 / 82 (73.2%) |
| Разрывы Markdown-таблиц | 0 / 44 | 4 / 26 (15.4%) |
| Разрывы Markdown-списков | 0 / 70 | 13 / 80 (16.3%) |
| Text context-loss | 8.8% | 87.1% |
| Effective context-loss (с метаданными) | 0.0% | 85.9% |
| Семантический context-loss (cosine < 0.55) | 0.0% | 0.0% |

S1 не покрывает 23.5% символов: AST-чанки не включают импорты/поля, BPMN-сводки
синтетические, а мягкий лимит MarkdownChunker пропускает абзац целиком (отсюда max 3533).
S2 покрывает 99.99%, но платит перекрытием 19.4% и потерей структуры. Полные
таблицы, формулы, гистограммы и ограничения — в
[comparison/report.md](comparison/report.md).

**Базы покрытия не совпадают.** `source_chars = 74 091` — длина нормализованного
текста на диске; она включает 153 символа девяти строк `<!-- page: N -->` вместе
с LF (9 × 17). `manifest totals.chars = 73 938` эти строки не считает. У S2 не
покрыто 10 символов — по одному завершающему `\n` в каждом из 10 документов,
поэтому точное покрытие `74 081 / 74 091 = 99.99%`, а не 100.0%.

Средний cosine валидных aligned-чанков: S1 `0.884` (P95 `0.94`), S2 `0.925`
(P95 `0.958`); ниже порога 0.55 — ни одного чанка в обеих стратегиях.

### Индексы

| Параметр | `data/index-s1` | `data/index-s2` |
|---|---|---|
| chunks / indexedDocuments | 98 / 98 | 99 / 99 |
| dim / embedder / maxTokens / batch | 1024 / bge-m3 / 512 / 8 | 1024 / bge-m3 / 512 / 8 |
| `embeddingContext` | `path+symbol+fqn+title+section-v1` | то же |
| Векторов в `vectors.jsonl` | 98 | 99 |
| `vectors.bin` | 404 560 байт | 408 688 байт |
| SHA-256 `vectors.bin` | `2f2e5ac9…` | `94681727…` |
| SHA-256 `vectors.jsonl` (`--strict`) | `b001e6c9…` | `721b713c…` |
| Холодная сборка (`durationMs`) | 61 859 мс | 76 920 мс |
| Повторная сборка из кэша | `embedded=0, fromCache=98` | `embedded=0, fromCache=99` |
| `verify-index --require-export` | ok, 38 проверок | ok, 38 проверок |
| L2-норма всех векторов | `1.000000` | `1.000000` |

Обе сборки запускаются одним `EMBEDDING_MODEL_PATH`, с
`--max-tokens 512 --batch 8`; в обоих `index-meta.json` совпадают `embedder`,
`dim`, `maxTokens`, `batchSize`, `embeddingContext`, `pooling=cls`,
`normalize=l2`. Отличаются только `strategy` (`structured`/`fixed`) и состав
чанков.

### Тайминги

| Шаг | Холодный `--clean` | Warm (кэш векторов) |
|---|---|---|
| `mvn test` | 15 с | 14 с |
| ingest (offline, `--clean`) | 4 с | 4 с |
| S1 chunk + add-meta | 8 с | 7 с |
| S2 chunk + add-meta | 8 с | 9 с |
| validate S1/S2 | 11 с | 11 с |
| index S1 | 70 с | 8 с (845 мс внутри) |
| index S2 | 85 с | 7 с (783 мс внутри) |
| export vectors (оба) | 7 с | 6 с |
| verify (оба) | 7 с | 6 с |
| compare | 10 с | 9 с |
| **Итого** | **226 с (3 мин 46 с)** | **81 с (1 мин 21 с)** |

Почти всё холодное время — эмбеддинги bge-m3 на CPU; warm-прогон читает
`vectors.bin` и проверяет, что индексы и экспорт побайтово детерминированы.
Повторный `compare` даёт те же SHA-256 для `report.md`, `report.json` и
`violations_audit.csv`. Точные значения — в `logs/run.log` и
`data/index-*/index-meta.json`.

### Ручной аудит

`comparison/violations_audit.csv` содержит 132 строки (S1: 0 разрывов, S2: 132).
Проверено 20: 15 истинных разрывов, 5 ложных срабатываний (25% выборки; не
экстраполируется на все 132 без полной разметки). Вердикты хранятся в
[comparison/audit_decisions.json](comparison/audit_decisions.json) и
применяются при повторном прогоне по `violation_id`, `chunk_id`, `kind`,
offset и роли границы; протокол — в
[comparison/manual_audit.md](comparison/manual_audit.md). Java README корпуса и
PDFBox иначе расставляют строки, чем прежний Python-прогон, поэтому 11 границ
получили новые id/offsets и были перепроверены заново.

## Артефакты

```
day21_document_indexing/
├── README.md                  # этот файл
├── demo21.mov                 # видеодемонстрация (3 мин 04 с)
├── VIDEO_SCRIPT.md            # сценарий записи видео
├── NOTICE.md                  # происхождение перенесённых классов
├── docs/JAVA_API.md           # API/CLI, фактические прогоны t1–t4
├── pom.xml                    # Java 21, Lucene, ONNX, PDFBox, Jackson, JUnit
├── run.sh                     # единый Maven-пайплайн
├── config/
│   ├── corpus.json            # источники, отбор, нормализация, page-equivalent
│   └── fixed.json             # S2: 1000/200/newline
├── src/main/java/.../day21/   # cli, corpus, scan, chunk, analysis, embed, index, io, model
├── src/test/java/.../day21/   # 143 JUnit (149 с моделью)
├── testdata/synthetic/        # безопасные fixtures, используются JUnit
├── corpus-java/               # GIT-IGNORED: raw, manifest, текст корпуса
├── data/                      # GIT-IGNORED: chunks, два индекса, векторы
├── logs/                      # GIT-IGNORED
└── comparison/
    ├── report.md              # агрегаты, формулы, ограничения — коммитится
    ├── report.json            # то же машинночитаемо — коммитится
    ├── violations_audit.csv   # 132 строки, без исходного текста — коммитится
    ├── manual_audit.md        # протокол и 20 вердиктов — коммитится
    ├── audit_decisions.json   # решения аудита для повторного прогона — коммитится
    └── examples/              # GIT-IGNORED: реальные фрагменты
```

## Lucene + JSON и почему без FAISS

Задание допускает FAISS/SQLite/JSON. Выбран **Lucene + JSON**:

- Lucene 10.1.0 (HNSW COSINE + BM25) — проверенный движок; векторы bge-m3
  считаются Java-кодом через ONNX Runtime, без donor JAR;
- JSON-индекс — это `chunks.jsonl` + `vectors.jsonl` + `index-meta.json` +
  `vectors-diagnostics.json`; `vectors.jsonl` читается stdlib-кодом без Java;
- FAISS не используется сознательно: он добавил бы вторую ступень хранения без
  выигрыша, а собственная реализация bge-m3 вне Java поставила бы под сомнение
  утверждение «одна модель для двух стратегий».

Формат `vectors.bin`: big-endian `SUF1` (`0x53554631`), version 1, dim, count;
записи `uint8 len + UTF-8 key + float32[dim]`. Ключ кэша —
`d21-context-v1:<chunk_id>`; старые donor-ключи `context-v1:*` не
переиспользуются, поэтому смена схемы контекста не даёт молчаливых векторов.
Экспорт не выдумывает mapping и падает при неизвестном семействе ключей.

## Тесты

```bash
cd day21_document_indexing
mvn test                                             # 143 теста, 0 failures
EMBEDDING_MODEL_PATH=/path/to/bge-m3 mvn test        # 149 тестов, 0 failures
```

143 теста без модели: ingest/PDF, сканер и фильтры, Markdown/Java AST/BPMN/
PlantUML chunker'ы, id/offsets/UTF-16, fixed-окна и overlap, add-meta,
валидация/секреты, сравнение/P95/разрывы/context-loss, Lucene-поля,
кэш SUF1, экспорт и verify на `HashingEmbedder`. С `EMBEDDING_MODEL_PATH`
добавляются 6 ONNX-тестов реальной bge-m3; без переменной они корректно
пропускаются через JUnit assumption. Все fixtures синтетические и лежат в
`testdata/synthetic/**`; приватный корпус для тестов не нужен.

## Ограничения и что не проверено

- **Приватный корпус не в Git.** Без локальных `rc-robot-transport-srv`/
  `rc-robot-docs` полный pipeline не воспроизводится; тесты и агрегаты —
  воспроизводятся.
- PDF-текст из PDFBox 3.0.5 не побайтово равен прежнему `pypdf`: extracted
  SHA-256 отличается (`b414ef25…` против исторического `e20c2756…`), хотя
  символов те же 16 535. Поэтому Java README корпуса короче Python-версии, а
  строки/offsets в отчёте сдвинуты.
- S1 — «как есть» из structure-aware chunker'а: мягкий лимит Markdown и
  AST-исключения дают неполное покрытие; это свойство стратегии, а не ошибка
  пайплайна.
- Классификация разрывов эвристическая; ручной аудит — выборка 20 из 132,
  полная разметка не выполнялась.
- Retrieval-качество (recall/nDCG/RAG-ответы) не измерялось: сравнивается
  геометрия нарезки и сохранность контекста.
- Lucene 10.1.0 предупреждает о неподдерживаемой Java 25 при сборке Maven на
  JDK новее 21; проект компилируется с `--release 21`, тесты и индексация
  проходят, но для чистого лога лучше запускать Maven на JDK 21.
- Модель ≈2,7 ГБ не коммитится; без `EMBEDDING_MODEL_PATH` доступны только
  тесты без ONNX.
- Видео записано локально: [demo21.mov](demo21.mov), 3 мин 04 с. Публичная
  ссылка не добавлялась; сценарий — [VIDEO_SCRIPT.md](VIDEO_SCRIPT.md).

## Приватность и гигиена

- В коммитируемых файлах нет исходного текста: отчёт и CSV содержат только
  агрегаты, пути и диапазоны строк; реальные фрагменты — только в
  `comparison/examples/**` (git-ignored).
- `CourseValidator` запрещает абсолютные пути, `..`, `raw/`, `.git`,
  `target/**`, `src/test/**`, `.env*`, `*.pem/*.key/*.p12` и подписи приватных
  ключей/credentials.
- В конфиге `config/corpus.json` стоит `corpus.git_marker=false`; `CorpusIngestor`
  не создаёт `.git`, а в манифесте фиксирует `disabled` (или `existing`, если
  каталог уже был git-репозиторием). История транспорта читается read-only и
  фиксируется только commit SHA в манифесте.
- Секреты, ключи и `.env` не печатаются и не коммитятся; `.gitignore`
  покрывает `corpus/`, `corpus-java/`, `data/`, `logs/`, `target/`,
  `.m2-local/`, `comparison/examples/`, `models/`, `*.onnx`.
