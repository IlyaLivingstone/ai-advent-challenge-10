# NOTICE — происхождение исходников Day 22

Проект Day 22 (`day22-rag-query`) — самостоятельный Java 21/Maven-проект.
Он **не** зависит от Day 21 через Maven, не собирает соседний проект и не
использует donor JAR, `indexer.jar`, `sufler.jar`, `SUFLER_HOME` или
`java -jar` из чужих `target/`.

## Что копируется из Day 21

Day 22 не переписывает заново модели и embedding-слой, а копирует минимально
необходимые классы из `day21_document_indexing/src/main/java` в
`src/main/java` этого проекта. При копировании меняется только пакет
`com.ilyalivingstone.aiadvent.day21` → `com.ilyalivingstone.aiadvent.day22`
и импорты; алгоритмы, имена полей JSONL и формат индекса сохраняются, чтобы
Day 22 читал индексы Day 21 без конвертации.

| Файл в Day 22 | Источник в Day 21 | Изменения |
|---|---|---|
| `model/Chunk.java` | `model/Chunk.java` | пакет; модель и валидация JSONL-полей без изменений |
| `io/Sha256.java` | `io/Sha256.java` | пакет; проверка целостности `chunks.jsonl` |
| `index/ChunkJsonlReader.java` | `index/ChunkJsonlReader.java` | пакет; чтение `chunks.jsonl` индекса |
| `index/IndexMeta.java` | `index/IndexMeta.java` | пакет; чтение `index-meta.json` |
| `index/IndexFiles.java` | `index/IndexFiles.java` | пакет; имена файлов каталога индекса |
| `index/Fields.java` | `index/Fields.java` | пакет; имена и веса Lucene-полей |
| `index/Analyzers.java` | `index/Analyzers.java` | пакет; те же анализаторы, что при индексации |
| `embed/Embedder.java` | `embed/Embedder.java` | пакет; интерфейс эмбеддера |
| `embed/OnnxBgeM3Embedder.java` | `embed/OnnxBgeM3Embedder.java` | пакет; bge-m3 CLS + L2, путь модели извне |
| `embed/UnigramTokenizer.java` | `embed/UnigramTokenizer.java` | пакет; tokenizer.json |
| `embed/Vectors.java` | `embed/Vectors.java` | пакет; L2/cosine |
| `embed/HashingEmbedder.java` | `embed/HashingEmbedder.java` | пакет; только для offline-тестов, не для приёмки |
| `cli/Args.java` | `cli/Args.java` | пакет; общий парсер `--name value`/`--name=value` и флагов |
| `cli/CliException.java` | `cli/CliException.java` | пакет; исключение CLI с exit code |

`retrieval/**` (`SearchHit`, `Retriever`, `HybridRetriever`, `RetrievalConfig`,
`RetrievalResult`, `RetrievalException`, `RetrieverFactory`) и CLI-обвязка Day 22
(`Day22Cli`, `cli/Command`, `cli/ExitCodes`, `cli/IndexPaths`,
`cli/ModelOptions`, `cli/SearchCommand`, `cli/EvalCommand`, `cli/ReportCommand`,
`cli/ValidateQuestionsCommand`, `eval/**`, `report/**`) — **новый код Day 22**,
а не копия Day 21: гибрид BM25+kNN+RRF, оценка и отчёты в Day 21
отсутствовали.

`index/LuceneVectors.java` и `index/IndexSnapshot.java` из Day 21 **не
копируются**: retrieval-слой открывает Lucene напрямую и читает нужные
stored-поля. Классы ingest/chunk/analysis/compare и CLI-команды Day 21 не
нужны и не переносятся; из пакета `cli` скопированы только общие
`Args`/`CliException` (парсер и exit code), а не команды. Это минимальный
набор; если t2 при реализации скопирует дополнительный support-класс, он
обязан добавить строку в таблицу выше.

## Происхождение Day 21 (второе звено)

Day 21, в свою очередь, перенёс часть классов из read-only checkout
`sufler-rc-robot` (`ru.a3lab.sufler.*`) и адаптировал их под generic-корпус.
Полная таблица происхождения — в
`day21_document_indexing/NOTICE.md`. Для Day 22 существенны только
embedding- и index-компоненты; донорские `search`/`ask`/`server`/`rerank`
не копировались ни в Day 21, ни в Day 22.

## Лицензии и внешние зависимости

Все внешние зависимости объявлены в `pom.xml` и скачиваются из Maven Central:

| Компонент | Версия | Лицензия | Назначение |
|---|---|---|---|
| Jackson Databind | 2.18.2 | Apache-2.0 | JSON/JSONL |
| Lucene Core | 10.1.0 | Apache-2.0 | BM25 + kNN по индексу Day 21 |
| Lucene Analysis Common | 10.1.0 | Apache-2.0 | те же анализаторы, что в Day 21 |
| ONNX Runtime Java | 1.20.0 | MIT | bge-m3 |
| JUnit Jupiter | 5.11.4 | EPL-2.0 | тесты |

Модель bge-m3 (BAAI, MIT) и её `tokenizer.json`/`config.json`/`*.onnx`
(≈2,7 ГБ) в Git не коммитятся: путь передаётся через `EMBEDDING_MODEL_PATH`
или `--embedding-model`. Абсолютных путей к модели в исходниках нет.

## Границы самостоятельности

- В `pom.xml` нет зависимости на `day21-document-indexing`.
- Сборка и тесты Day 22 не вызывают Maven/`target/`/JAR соседнего проекта.
- Индекс Day 21 — **runtime-вход**: он передаётся через `--index` /
  `RAG_INDEX_DIR` и остаётся git-ignored. Его отсутствие не ломает
  `mvn test`: offline-тесты используют синтетический Lucene-fixture.
- Секреты, приватный корпус, индексы, raw prompts/answers и полные
  приватные цитаты не коммитятся; см. `.gitignore`.
