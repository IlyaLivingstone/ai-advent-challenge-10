# NOTICE — происхождение исходников

Проект Day 21 (`day21-document-indexing`) — самостоятельный Java 21/Maven-проект.
Он не запускает `indexer.jar`, `sufler.jar` и не требует `SUFLER_HOME`.

## Переиспользованные классы

Следующие классы перенесены из внешнего checkout `sufler-rc-robot`
(пакет `ru.a3lab.sufler.indexer`) и адаптированы под пакет
`com.ilyalivingstone.aiadvent.day21` и generic-корпус дня 21:

| Файл здесь | Исходный файл донора | Изменения |
|---|---|---|
| `chunk/MarkdownChunker.java` | `indexer/.../doc/MarkdownChunker.java` | пакет, UTF-8/Javadoc; алгоритм H1–H3 и разбиение по абзацам сохранены |
| `chunk/JavaAstChunker.java` | `indexer/.../code/JavaAstChunker.java` | пакет; внешний JavaParser заменён на штатный JDK compiler API (`javax.tools`/`com.sun.source`), алгоритм сводки/методов сохранён |
| `chunk/ProcessChunker.java` | `indexer/.../doc/ProcessChunker.java` | пакет; сводка BPMN по XML DOM |
| `chunk/DiagramChunker.java` | `indexer/.../doc/DiagramChunker.java` | пакет; PlantUML/Mermaid-сегментация |
| `model/RawChunk.java` | `indexer/.../model/RawChunk.java` | пакет; без изменений полей |
| `io/Ids.java` | `indexer/.../io/Ids.java` | пакет; алгоритм детерминированного 16-hex id |
| `io/Json.java` | `indexer/.../io/Json.java` | пакет; минимальный JSON-эскейпер |
| `scan/FileFilters.java` | `indexer/.../scan/FileFilters.java` | пакет; правила исключений сохранены |

`model/Chunk`, `scan/CourseCorpusScanner`, `corpus/**` и CLI написаны для этого
проекта заново; `io/JsonlWriter` адаптирован из донора под generic-метаданные. A3Lab-специфичные `UnitCatalog`,
`GitMetadata`, `Indexer`, `ask/server/rerank/REST` не переносились.

## Ограничения происхождения

- Внешний checkout `sufler-rc-robot` на момент переноса не является git-репозиторием,
  поэтому commit SHA донора в NOTICE не фиксируется.
- Внешний проект использовался только для чтения; его `pom.xml`, JAR’ы и файлы
  не изменялись и в сборке не участвуют.
- Приватные исходники `rc-robot-transport-srv` и извлечённый текст корпуса
  в Git не попадают. Синтетические fixtures в `testdata/synthetic/**` безопасны
  для коммита.

## Фактические отличия Java ingest от прежнего Python-прогона

Java-прогон в `corpus-java/` (git-ignored) сохраняет состав текущего корпуса:
10 документов, 9 страниц PDF, source types `readme/article/pdf/code`,
transport commit `53c49eab854e5e194c940ad6d5d8499818f82de4`.

Отличия зафиксированы честно:

| Артефакт | Python `corpus/` | Java `corpus-java/` | Причина |
|---|---|---|---|
| raw PDF SHA-256 | `e0d36581c4cd80c9699f546769c2d8e5fd89b9fb4760d805abf795256b52630c` | тот же | raw-байты не меняются |
| extracted PDF SHA-256 | `e20c275641e28232a418c7c384790c40d362e04ebc02955b32f6a085108b6a20` | `b414ef25b962e36404d3c5a733076852da32416227a13b2ce1b286de7dd9e65f` | PDFBox 3.0.5 иначе раскладывает extracted-текст, чем pypdf |
| extracted PDF chars | 16 535 | 16 535 | текст той же длины, но не побайтово тот же |
| README корпуса | генерировался Python ingest (удалён) | генерируется Java ingest | текст описывает self-contained Java-путь |
| totals | 74 477 chars, 41.38 стр. экв. | 73 938 chars, 41.08 стр. экв. | разница README; минимум 30 и диапазон 35–45 соблюдены |
| `.git` маркер | `git init` без коммитов | не создаётся (`git_marker = "disabled"`) | generic-сканер не требует VCS |

PDFBox версия зафиксирована в `pom.xml` (`3.0.5`). При повторном Java-прогоне
manifest и артефакты детерминированы.

## Компоненты t2: embeddings, Lucene, экспорт и проверка индексов (2026-11-30)

Дополнительно из read-only checkout `sufler-rc-robot` перенесены только
embedding- и index-компоненты; `search`, `ask`, `server`, `rerank`,
`DuplicateCatalog`, `ChunkWindows` и `SearchSummary` не копировались.

| Файл здесь | Исходный файл донора | Изменения |
|---|---|---|
| `embed/Embedder.java` | `search/.../embed/Embedder.java` | пакет; добавлен `batchSize()` для метаданных индекса |
| `embed/OnnxBgeM3Embedder.java` | `search/.../embed/OnnxBgeM3Embedder.java` | пакет; убраны свойства `sufler.*` и `SUFLER_EP`, путь модели задаётся явно (`--model`/`EMBEDDING_MODEL_PATH`); CLS-pooling + L2 и сортировка батчей по длине сохранены |
| `embed/UnigramTokenizer.java` | `search/.../embed/UnigramTokenizer.java` | пакет; алгоритм Unigram/Viterbi не менялся |
| `embed/EmbeddingCache.java` | `search/.../embed/EmbeddingCache.java` | пакет; формат `SUF1` совместим, запись отсортирована по ключу для детерминизма |
| `embed/EmbeddingCacheReader.java` | — | новый строгий разбор кэша для diagnostics/verify |
| `embed/HashingEmbedder.java`, `embed/Vectors.java` | `search/.../embed/*` | пакет; заглушка для JUnit |
| `index/Fields.java` | `search/.../index/Fields.java` | generic-поля дня 21: обязательные `s_source/s_file/s_section/s_chunk_id/s_strategy/s_*`; убраны repo/commit/summary |
| `index/Analyzers.java` | `search/.../index/Analyzers.java` | пакет; StandardTokenizer + WordDelimiterGraphFilter + RussianAnalyzer |
| `index/LuceneIndexBuilder.java` | `search/.../index/SearchIndexBuilder.java` | generic-чанки, обязательные метаданные в stored-полях, новый контекст эмбеддинга; убраны repo/commit, оконные чанки и duplicate-catalog |
| `index/ChunkJsonlReader.java`, `EmbeddingContext.java`, `IndexMeta.java`, `IndexFiles.java`, `IndexSnapshot.java`, `LuceneVectors.java`, `VectorExporter.java`, `IndexVerifier.java`, `Index*Command.java` | — | новые компоненты самодостаточного проекта |

Зависимости объявлены в `pom.xml` напрямую из Maven Central: Lucene 10.1.0
(Apache-2.0), ONNX Runtime Java 1.20.0 (MIT), Jackson 2.18.2 (Apache-2.0),
PDFBox 3.0.5 (Apache-2.0), JUnit 5.11.4 (EPL-2.0). Donor JAR, `indexer.jar`
и `sufler.jar` не используются, `SUFLER_HOME` не требуется.

Модель bge-m3 (BAAI, MIT) и её `tokenizer.json`/`config.json`/`*.onnx`
(≈2,7 ГБ) в Git не коммитятся: путь передаётся через `EMBEDDING_MODEL_PATH`
или `--model`. В исходниках нет абсолютных путей к модели.

Контекст эмбеддинга намеренно изменён относительно донора: вместо
`repo+path+symbol+fqn+title+text` используется
`path+symbol+fqn+title+section+text` (`embeddingContext=
"path+symbol+fqn+title+section-v1"`). Ключ кэша — `d21-context-v1:<chunk_id>`,
поэтому старые donor-векторы `context-v1:*` не переиспользуются молча.


## Компоненты t4: единый Maven-пайплайн (2026-11-30)

`run.sh` вызывает только Maven (`mvn test` и `mvn exec:java`). В нём нет
`java -jar`, `indexer.jar`, `sufler.jar`, `SUFLER_HOME` и путей к donor
`target/`; `EMBEDDING_MODEL_PATH` и `RC_ROBOT_TRANSPORT_ROOT` передаются
из окружения. Устаревший Python-слой (`tools/**`, `tests/**`,
`requirements.txt`, `.venv/`) удалён из сдачи после успешного Java-прогона.
Синтетические fixtures `testdata/synthetic/**` сохранены: их используют
JUnit-тесты.

Все generated-артефакты (`corpus-java/**`, `data/**`, `logs/**`,
`target/**`, `comparison/examples/**`) остаются локальными и перечислены в
`.gitignore`; в Git попадают Java-исходники, `pom.xml`, тесты, docs и
агрегированные отчёты `comparison/report.md|json`,
`comparison/violations_audit.csv`, `comparison/manual_audit.md`,
`comparison/audit_decisions.json` без текста приватных источников.
